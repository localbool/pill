// PO-2D: the presentation editor's direct-manipulation canvas against the real engine. First with no page: what a move,
// a resize, a style, a delete and a filmstrip reorder stage is what the prebuilt `pill-office-wasm` takes, through the
// edit session (one undo step each, undone and redone), with the engine's own refusals said and nothing changed. Then
// in the app (when CHROME is set and the hub is built): a shape picked shows its frame, eight handles and the
// inspector; dragged it moves (one step, undone by Cmd/Ctrl+Z); a handle resizes it; Escape drops a drag with nothing
// staged; arrows nudge, Alt+arrows resize, Delete deletes; a double click opens its text; a slide dragged in the
// filmstrip moves; on a phone (a finger) the inspector is a bar that scrolls sideways and a selected shape drags by touch.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const WASM = resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [W, JR, S, O, D] = await loadMany(["deliverables/office/wasmClient", "deliverables/office/opJournal", "deliverables/office/editSession", "deliverables/office/officeOps", "deliverables/office/deckModel"]);

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}
const KEY = { deliverableId: "del_po2d", baseRevisionId: "rev_1", baseSha256: "cd".repeat(32) };

async function engine() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(WASM) });
  const refusalOf = (e) => (typeof e === "object" && e && "code" in e ? new W.OfficeRefusal(e) : e);
  return {
    glue,
    engine: {
      async inspectDocument(bytes) {
        try {
          return glue.inspect_document(bytes);
        } catch (e) {
          throw refusalOf(e);
        }
      },
      async applyOperationsDetailed(bytes, batch) {
        try {
          return glue.apply_operations_detailed(bytes, J(batch));
        } catch (e) {
          throw refusalOf(e);
        }
      },
    },
  };
}

/** A three-slide deck the engine writes: a title, a text box at a known place, and the slide copied twice, retitled. */
function seedDeck(glue) {
  const apply = (b, ops) => glue.apply_operations(b, J(ops));
  let b = glue.create_blank("pptx");
  const first = glue.inspect_document(b).deck.slides[0];
  const title = first.shapes.find((x) => x.has_text_frame);
  b = apply(b, [
    { op: "pptx_replace_shape_text", slide_index: 0, shape: { index: title.shape_index }, new_text: "Launch plan" },
    { op: "pptx_add_text_box", slide_index: 0, x: 914400, y: 4114800, cx: 6400800, cy: 914400, text: "Three steps to launch" },
    { op: "pptx_add_text_box", slide_index: 0, x: 8_534_400, y: 457_200, cx: 3_048_000, cy: 685_800, text: "Right note" },
    { op: "pptx_duplicate_slide", slide_index: 0 },
    { op: "pptx_duplicate_slide", slide_index: 1 },
    { op: "pptx_replace_shape_text", slide_index: 1, shape: { index: title.shape_index }, new_text: "Second" },
    { op: "pptx_replace_shape_text", slide_index: 2, shape: { index: title.shape_index }, new_text: "Third" },
  ]);
  return Buffer.from(b);
}

const boxOf = (deck, slideIndex, text) => deck.slides[slideIndex].shapes.find((s) => s.text === text);

describe("PO-2D: the canvas's operations on the real engine (prebuilt pill-office-wasm)", { skip: existsSync(WASM) ? false : "no prebuilt pill-office-wasm in the tree" }, () => {
  test("a move and a resize are one undo step each; the box lands where the canvas dropped it", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(seedDeck(glue), e, new JR.OpJournal(KEY, memoryStorage()));
    const deck0 = session.view.inspection.deck;
    const s = deck0.slides[0];
    const box = boxOf(deck0, 0, "Three steps to launch");
    assert.ok(box?.bounds, "the text box has bounds");
    const size = D.slideSize(deck0);
    const lines = D.snapLines(s, size, D.shapeKeyOf(s.slide_id, box));
    // A drag of a fifth of the slide to the right, snapped as the canvas snaps.
    const moved = D.snapMove(D.moveBounds(box.bounds, size.w / 5, 0), lines, size).bounds;
    const ops = O.shapeTransformOps(0, s.slide_id, O.shapeById(box.shape_id, box.shape_index), box.bounds, moved);
    assert.equal(ops.length, 1);
    const r = await session.stage({ label: "Move shape", ops });
    assert.equal(r.ok, true, r.message);
    const after = boxOf(session.view.inspection.deck, 0, "Three steps to launch").bounds;
    assert.deepEqual(after, { x: ops[0].x, y: ops[0].y, cx: ops[0].cx, cy: ops[0].cy });
    // Resized by its south-east handle, never below 0.25 in.
    const grown = D.resizeBounds(after, "se", -9e9, 300000);
    const r2 = await session.stage({ label: "Resize shape", ops: O.shapeTransformOps(0, s.slide_id, O.shapeById(box.shape_id, box.shape_index), after, grown) });
    assert.equal(r2.ok, true, r2.message);
    const resized = boxOf(session.view.inspection.deck, 0, "Three steps to launch").bounds;
    assert.equal(resized.cx, D.MIN_SHAPE_EMU);
    assert.equal(resized.cy, after.cy + 300000);
    // Undo twice: where it began. Redo once: moved again.
    await session.undo();
    await session.undo();
    assert.deepEqual(boxOf(session.view.inspection.deck, 0, "Three steps to launch").bounds, box.bounds);
    await session.redo();
    assert.deepEqual(boxOf(session.view.inspection.deck, 0, "Three steps to launch").bounds, after);
  });

  test("a placeholder placed by its layout takes a transform of its own when all four are given", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(Buffer.from(glue.create_blank("pptx")), e, new JR.OpJournal({ ...KEY, deliverableId: "ph" }, memoryStorage()));
    const s = session.view.inspection.deck.slides[0];
    const ph = s.shapes.find((x) => x.has_text_frame);
    const target = { x: 914400, y: 457200, cx: 5486400, cy: 1371600 };
    const ops = O.shapeTransformOps(0, s.slide_id, O.shapeById(ph.shape_id, ph.shape_index), ph.bounds ?? null, target);
    assert.deepEqual(Object.keys(ops[0]).filter((k) => ["x", "y", "cx", "cy"].includes(k)).sort(), ["cx", "cy", "x", "y"]);
    const r = await session.stage({ label: "Move shape", ops });
    assert.equal(r.ok, true, r.message);
    const again = session.view.inspection.deck.slides[0].shapes.find((x) => x.shape_index === ph.shape_index);
    assert.deepEqual(again.bounds, target);
  });

  test("fill, outline, text colour and size, then a delete; an empty style is never sent (the engine refuses it)", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(seedDeck(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "style" }, memoryStorage()));
    const s = session.view.inspection.deck.slides[0];
    const box = boxOf(session.view.inspection.deck, 0, "Three steps to launch");
    const sel = O.shapeById(box.shape_id, box.shape_index);
    for (const [label, style] of [
      ["Fill", { fill: "3A6DB8" }],
      ["Fill", { fill: "none" }],
      ["Outline", { line_color: "#C0392B" }],
      ["Outline width", { line_width: 2 * O.EMU_PER_PT }],
      ["Text color", { text: { color: "FFFFFF" } }],
      ["Font size", { text: { size_pt: 32 } }],
      ["Format bold", { text: { bold: true } }],
    ]) {
      const ops = O.shapeStyleOps(0, s.slide_id, sel, style);
      assert.equal(ops.length, 1, label);
      const r = await session.stage({ label, ops });
      assert.equal(r.ok, true, `${label}: ${r.message ?? ""}`);
    }
    // What the cleaning keeps from the engine: an empty style or text format is refused there.
    assert.throws(() => glue.apply_operations(session.view.bytes, J([{ op: "pptx_set_shape_style", slide_index: 0, shape: sel, style: {} }])));
    assert.deepEqual(O.shapeStyleOps(0, s.slide_id, sel, { text: {} }), []);
    // Deleted: gone from the slide, the rest kept; undone: back.
    const del = await session.stage({ label: "Delete shape", ops: O.deleteShapeOps(0, s.slide_id, sel) });
    assert.equal(del.ok, true, del.message);
    assert.equal(boxOf(session.view.inspection.deck, 0, "Three steps to launch"), undefined);
    assert.ok(session.view.inspection.deck.slides[0].shapes.some((x) => x.text === "Launch plan"));
    await session.undo();
    assert.ok(boxOf(session.view.inspection.deck, 0, "Three steps to launch"));
    // The saved deck opens again, editable.
    const again = glue.inspect_document(session.view.bytes);
    assert.equal(again.capabilities.level, "editable");
  });

  test("a group or a chart is not offered for moving; the engine refuses what the canvas never stages", async () => {
    const { glue } = await engine();
    const bytes = seedDeck(glue);
    const deck = glue.inspect_document(bytes).deck;
    const c = D.canvasShapes(deck.slides[0], D.slideSize(deck), O.lockedTargets(glue.inspect_document(bytes).capabilities));
    // Every shape has a box, placeholders included (the engine resolves the box a placeholder takes from its layout or
    // master), so every one is on the canvas: the title as well as the text box.
    assert.ok(deck.slides[0].shapes.every((x) => x.bounds && c.some((h) => h.shape === x)));
    assert.ok(c.some((h) => h.shape.text === "Launch plan") && c.some((h) => h.shape.text === "Three steps to launch"));
    assert.ok(c.every((h) => (["shape", "picture", "connector"].includes(h.shape.kind) ? h.transformable : !h.transformable)));
    // A transform that sets nothing is refused: the canvas always gives the whole box.
    const box = boxOf(deck, 0, "Three steps to launch");
    assert.throws(() => glue.apply_operations(bytes, J([{ op: "pptx_set_shape_transform", slide_index: 0, shape: { id: box.shape_id } }])));
  });

  test("a slide dropped in the filmstrip is reordered by ids, every slide once", async () => {
    const { glue, engine: e } = await engine();
    const { session } = await S.OfficeEditSession.open(seedDeck(glue), e, new JR.OpJournal({ ...KEY, deliverableId: "film" }, memoryStorage()));
    const ids = session.view.inspection.deck.slides.map((s) => s.slide_id);
    // The first tile dragged past the third's centre: the insertion line after it.
    const to = D.dropIndex(D.dropSlot([10, 30, 50], 55), 0, 3);
    assert.equal(to, 2);
    const r = await session.stage({ label: "Move slide", ops: O.moveSlideOps(ids, 0, to) });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(session.view.inspection.deck.slides.map((s) => s.slide_id), [ids[1], ids[2], ids[0]]);
    assert.deepEqual(D.slideTitles(session.view.inspection.deck.slides), ["Second", "Third", "Launch plan"]);
  });
});

// ------------------------------------------------------------------------------------------------- in the app

const HUB_BIN = resolve(here, "../../../target/release/pill-hub");
const browserSkip = !process.env.CHROME ? "CHROME is not set" : !existsSync(HUB_BIN) ? "no release pill-hub" : !existsSync(WASM) ? "no prebuilt pill-office-wasm" : false;

describe("PO-2D: the canvas in the app", { skip: browserSkip }, () => {
  test("pick, drag, resize, Escape, keys, delete, text and filmstrip reorder (desktop); bar and touch drag (phone)", { timeout: 300_000 }, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
    const { glue } = await engine();
    const bytes = seedDeck(glue);
    const app = await openApp({ width: 1440, height: 900, signal: t.signal });
    try {
      const project = rows(app.hub, "project")[0]?.id ?? null;
      const title = `Canvas ${Date.now().toString(36)}`;
      cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
      // A deck of its own for each device: edits save themselves a beat after the last one, so a deck edited on one is no
      // longer the seed's on the next.
      const deck = (name) => registerKept(app.hub, { project, thread, name, mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes });
      const decks = { desktop: deck("Canvas deck.pptx"), phone: deck("Canvas deck, phone.pptx"), pad: deck("Canvas deck, iPad.pptx") };
      const MAIN = "section.dlv:not([data-placement=inline])";
      const open = async (id) => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector(${J(`${MAIN} .dlv-office-deck img`)})`, 30_000);
        await app.until(`document.querySelectorAll(${J(`${MAIN} .dlv-od-hit`)}).length >= 1`, 15_000);
        await sleep(400);
      };
      // The page loaded again as another device, no deck open: the last one is left first (its save runs before it
      // closes), so the reload never cuts a save off and the deck opened next is never answered by the one before.
      const reload = async () => {
        await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
        await app.until(`!document.querySelector(${J(MAIN)})`, 30_000);
        await app.run("(window.__leaving = true)");
        await app.send("Page.reload", { ignoreCache: false });
        await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
      };
      await open(decks.desktop);

      const s0 = glue.inspect_document(bytes).deck.slides[0];
      const { w: s0w, h: s0h } = D.slideSize(glue.inspect_document(bytes).deck);
      const tb = boxOf(glue.inspect_document(bytes).deck, 0, "Three steps to launch");
      const KEYS = { box: D.shapeKeyOf(s0.slide_id, tb), right: D.shapeKeyOf(s0.slide_id, boxOf(glue.inspect_document(bytes).deck, 0, "Right note")) };
      const HIT = (k) => `${MAIN} .dlv-od-hit[data-shape="${k}"]`;
      const geo = (k) => app.run(`(() => { const e = document.querySelector(${J(HIT(k))}); if (!e) return null; const r = e.getBoundingClientRect(); return { left: parseFloat(e.style.left), top: parseFloat(e.style.top), width: parseFloat(e.style.width), height: parseFloat(e.style.height), cx: r.left + r.width / 2, cy: r.top + r.height / 2, focused: document.activeElement === e }; })()`);
      const slideW = () => app.run(`document.querySelector(${J(`${MAIN} .dlv-od-slide`)}).getBoundingClientRect().width`);
      // #42861: the inspector's Arrange section as laid out: its shown sub-labels and named groups, the live W and H, each
      // rail's edges (Position, W, H, Order), any step under a finger's 44px, and whether the panel overflows.
      const arrange = () =>
        app.run(`(() => { const p = document.querySelector(${J(`${MAIN} .dlv-od-panel`)}); const a = p && p.querySelector(".dlv-od-arrange"); if (!a) return null; const shown = (e) => e.getClientRects().length > 0; const v = (i) => a.querySelector(".dlv-od-dim:nth-child(" + i + ") .dlv-od-dim-v")?.textContent.trim() ?? null; return { mode: p.classList.contains("is-panel") ? "panel" : "bar", labels: [...a.querySelectorAll(".dlv-od-sublabel")].filter(shown).map((e) => e.textContent.trim()), groups: [...a.querySelectorAll("[role=group]")].map((g) => g.getAttribute("aria-label")), w: v(1), h: v(2), rails: [...a.querySelectorAll(".dlv-od-seg, .dlv-od-dim")].map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, h: r.height }; }), small: [...a.querySelectorAll("button")].filter((b) => { const r = b.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map((b) => b.getAttribute("aria-label")), overX: p.scrollWidth > p.clientWidth + 1, overY: p.scrollHeight > p.clientHeight + 1, aOverX: a.scrollWidth > a.clientWidth + 1 }; })()`);
      const flush = (rails) => rails.length > 0 && Math.max(...rails.map((r) => r.l)) - Math.min(...rails.map((r) => r.l)) <= 1 && Math.max(...rails.map((r) => r.r)) - Math.min(...rails.map((r) => r.r)) <= 1;
      const mouse = (type, x, y, extra = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
      const key = (k, code, vk, modifiers = 0) =>
        app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
      const drag = async (from, to, { steps = 10, beforeUp, modifiers = 0 } = {}) => {
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y, modifiers });
        await mouse("mousePressed", from.x, from.y, { modifiers });
        for (let i = 1; i <= steps; i++) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, button: "left", buttons: 1, modifiers });
        if (beforeUp) await beforeUp();
        await mouse("mouseReleased", to.x, to.y, { modifiers });
      };
      const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;
      const until = (expr, ms = 10_000) => app.until(expr, ms);
      // An edit drawn, and in: a dropped shape is drawn where it was let go before the engine has the edit, and until
      // then the editor takes no key, drag or reorder (`busy()`), so the next step would be lost. Its buttons say when:
      // the picked shape's Delete, or the slide's Duplicate with nothing picked.
      const IDLE = `((b) => b.length > 0 && b.every((x) => !x.disabled))([...document.querySelectorAll(${J(`${MAIN} .dlv-od-panel .dlv-od-del, ${MAIN} .dlv-sp-toolbar button[aria-label="Duplicate slide"]`)})])`;
      // Both at one look: an edit the engine refused is drawn where it was let go, then put back as its buttons come alive.
      const landed = (expr) => until(`(${expr}) && ${IDLE}`);

      // P2-B: a double click on a shape on the right half, nothing picked yet, opens its text: the inspector stays back
      // between the two clicks, so the second lands where the first did.
      const r0 = await geo(KEYS.right);
      assert.ok(r0 && r0.left > 50, "the right-hand text box is on the canvas, right of centre");
      await mouse("mousePressed", r0.cx, r0.cy, { clickCount: 1 });
      await mouse("mouseReleased", r0.cx, r0.cy, { clickCount: 1 });
      await mouse("mousePressed", r0.cx, r0.cy, { clickCount: 2 });
      await mouse("mouseReleased", r0.cx, r0.cy, { clickCount: 2 });
      await until(`document.activeElement?.matches?.(".dlv-od-edit") && document.activeElement.value === "Right note"`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-edit`)})`);
      await app.run(`(document.querySelector(${J(HIT(KEYS.right))}).focus(), true)`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-sel`)}) && !document.querySelector(${J(`${MAIN} .dlv-od-panel`)})`);

      // P1-1: one press on a shape not picked yet picks and drags it (Alt: no snapping, so the drop is exact). The
      // inspector waits for the drop, so the slide neither moves nor shrinks under the cursor.
      let g = await geo(KEYS.box);
      assert.ok(g, "the text box is on the canvas");
      const Wd = await slideW();
      let during = null;
      await drag({ x: g.cx, y: g.cy }, { x: g.cx + 150, y: g.cy }, { modifiers: 1, beforeUp: async () => (during = await app.run(`({ panel: !!document.querySelector(${J(`${MAIN} .dlv-od-panel`)}), w: document.querySelector(${J(`${MAIN} .dlv-od-slide`)}).getBoundingClientRect().width, frame: !!document.querySelector(${J(`${MAIN} .dlv-od-sel`)}) })`)) });
      assert.equal(during.panel, false, "no inspector while the first press drags");
      assert.equal(during.frame, true, "the frame shows at once");
      assert.ok(Math.abs(during.w - Wd) < 0.5, "the slide keeps its size under the press");
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) - ${g.left + (150 / Wd) * 100}) < 0.06`);
      await until(`!!document.querySelector(${J(`${MAIN} .dlv-od-panel.is-panel`)})`);
      await key("z", "KeyZ", 90, 2);
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) - ${g.left}) < 0.05`);
      // Let go of the pick (Escape on the picked shape) for the click that follows.
      await app.run(`(document.querySelector(${J(HIT(KEYS.box))}).focus(), true)`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-sel`)})`);

      // A click picks: frame, eight handles, the inspector panel beside the slide (desktop), the geometry in inches.
      g = await geo(KEYS.box);
      await mouse("mousePressed", g.cx, g.cy);
      await mouse("mouseReleased", g.cx, g.cy);
      await until(`document.querySelectorAll(${J(`${MAIN} .dlv-od-sel .dlv-od-handle`)}).length === 8`);
      await until(`!!document.querySelector(${J(`${MAIN} .dlv-od-panel.is-panel`)})`);
      const panel = await app.run(`(() => { const p = document.querySelector(${J(`${MAIN} .dlv-od-panel`)}); return { scrollX: p.hasAttribute("data-scroll-x"), geo: p.querySelector(".dlv-od-geo")?.textContent ?? "", buttons: [...p.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.textContent.trim()) }; })()`);
      assert.equal(panel.scrollX, false, "the side panel is no sideways strip");
      assert.match(panel.geo, /^X \d+\.\d" · Y \d+\.\d" · \d+\.\d" × \d+\.\d"$/);
      for (const b of ["Edit text", "Move shape left", "W+ wider", "Delete shape"]) assert.ok(panel.buttons.includes(b), b);
      // 1D: Bold and the size moved to the toolbar above the slide, which shows them while a text shape is picked.
      assert.equal(await app.run(`!!document.querySelector(${J(`${MAIN} .dlv-sp-toolbar button[aria-label="Bold"]`)})`), true, "Bold in the top toolbar");
      // #42861: Arrange is Position, Size and Order, each named, framed and one width; W and H read the shape's length and
      // follow a step (1% of the slide: 7.0" → 7.1" wide, 1.0" → 1.1" tall), and a step back puts it back.
      let ar = await arrange();
      assert.equal(ar.mode, "panel");
      assert.deepEqual(ar.labels, ["Position", "Size", "Order"]);
      assert.deepEqual(ar.groups, ["Position", "Size", "Order"]);
      assert.deepEqual([ar.w, ar.h], [D.inches(tb.bounds.cx), D.inches(tb.bounds.cy)]);
      assert.equal(ar.rails.length, 4, "Position, W, H and Order");
      assert.ok(flush(ar.rails), `the rails share both edges: ${J(ar.rails)}`);
      assert.equal(ar.overX || ar.aOverX, false, "nothing in the panel runs off its side");
      const press = (label) => app.run(`(document.querySelector(${J(`${MAIN} .dlv-od-arrange button[aria-label="${label}"]`)}).click(), true)`);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-arrange button[aria-label="W+ wider"]`)}).disabled`);
      await press("W+ wider");
      await until(`document.querySelector(${J(`${MAIN} .dlv-od-dim:nth-child(1) .dlv-od-dim-v`)})?.textContent.trim() === ${J(D.inches(tb.bounds.cx + s0w * 0.01))}`);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-arrange button[aria-label="H+ taller"]`)}).disabled`);
      await press("H+ taller");
      await until(`document.querySelector(${J(`${MAIN} .dlv-od-dim:nth-child(2) .dlv-od-dim-v`)})?.textContent.trim() === ${J(D.inches(tb.bounds.cy + s0h * 0.01))}`);
      assert.match(await app.run(`document.querySelector(${J(`${MAIN} .dlv-od-geo`)}).textContent`), new RegExp(`${D.inches(tb.bounds.cx + s0w * 0.01).replace(".", "\\.")} × ${D.inches(tb.bounds.cy + s0h * 0.01).replace(".", "\\.")}$`));
      // Each step waits for the last: a step is disabled while the one before it is staged.
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-arrange button[aria-label="W− narrower"]`)}).disabled`);
      await press("W− narrower");
      await until(`document.querySelector(${J(`${MAIN} .dlv-od-dim:nth-child(1) .dlv-od-dim-v`)})?.textContent.trim() === ${J(D.inches(tb.bounds.cx))}`);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-arrange button[aria-label="H− shorter"]`)}).disabled`);
      await press("H− shorter");
      await until(`document.querySelector(${J(`${MAIN} .dlv-od-dim:nth-child(2) .dlv-od-dim-v`)})?.textContent.trim() === ${J(D.inches(tb.bounds.cy))}`);
      // Two picked (Shift): Position stays; Size and Order go with their names. Shift on the second again: one again.
      let rn = await geo(KEYS.right);
      await mouse("mousePressed", rn.cx, rn.cy, { modifiers: 8 });
      await mouse("mouseReleased", rn.cx, rn.cy, { modifiers: 8 });
      await until(`document.querySelector(${J(`${MAIN} .dlv-od-panel-h`)})?.textContent.trim() === "2 shapes"`);
      ar = await arrange();
      assert.deepEqual(ar.labels, ["Position"]);
      assert.deepEqual(ar.groups, ["Position"]);
      assert.equal(ar.w, null);
      assert.equal(ar.rails.length, 1);
      rn = await geo(KEYS.right);
      await mouse("mousePressed", rn.cx, rn.cy, { modifiers: 8 });
      await mouse("mouseReleased", rn.cx, rn.cy, { modifiers: 8 });
      await until(`document.querySelectorAll(${J(`${MAIN} .dlv-od-arrange [role=group]`)}).length === 3`);
      // P2-2: Enter on the slide's own button (or anything but the picked shape) never opens the picked shape's text.
      await app.run(`(document.querySelector(${J(`${MAIN} .dlv-od-pick`)}).focus(), true)`);
      await key("Enter", "Enter", 13);
      await sleep(400);
      assert.equal(await app.run(`!!document.querySelector(${J(`${MAIN} .dlv-od-edit`)})`), false, "Enter on the slide opened no text");

      // A drag moves it, as one step; Cmd/Ctrl+Z puts it back.
      const W0 = await slideW();
      const start = await geo(KEYS.box);
      await drag({ x: start.cx, y: start.cy }, { x: start.cx + 150, y: start.cy });
      await landed(`parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) > ${start.left + 5}`);
      g = await geo(KEYS.box);
      assert.ok(Math.abs(g.left - start.left - (150 / W0) * 100) <= 1.1, `moved by about 150px (${g.left - start.left}%)`);
      assert.ok(near(g.top, start.top, 1.1));
      await key("z", "KeyZ", 90, 2);
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) - ${start.left}) < 0.05`);

      // Escape mid-drag: nothing staged, the box where it was.
      g = await geo(KEYS.box);
      await drag({ x: g.cx, y: g.cy }, { x: g.cx + 90, y: g.cy + 40 }, { beforeUp: () => key("Escape", "Escape", 27) });
      await sleep(800);
      const still = await geo(KEYS.box);
      assert.ok(near(still.left, start.left) && near(still.top, start.top), "Escape left the box as it was");

      // The south-east handle resizes it (still picked: a click now would open its text).
      await until(`!!document.querySelector(${J(`${MAIN} .dlv-od-handle[data-h=se]`)})`);
      const se = await app.run(`(() => { const r = document.querySelector(${J(`${MAIN} .dlv-od-handle[data-h=se]`)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await drag(se, { x: se.x + 120, y: se.y + 60 });
      await landed(`parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.width) > ${still.width + 3}`);
      g = await geo(KEYS.box);
      assert.ok(near(g.left, still.left) && near(g.top, still.top), "the north-west corner stays");

      // Keys on the picked shape: an arrow moves it a pixel's worth (1D: 9,525 EMUs; Shift ten), Alt+arrow resizes by
      // the same step, Delete deletes (undone).
      await app.run(`(document.querySelector(${J(HIT(KEYS.box))}).focus(), true)`);
      const k0 = await geo(KEYS.box);
      const px = (D.EMU_PER_PX / s0w) * 100;
      await key("ArrowRight", "ArrowRight", 39);
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) - ${k0.left + px}) < 0.01`);
      await key("ArrowRight", "ArrowRight", 39, 8);
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.left) - ${k0.left + 11 * px}) < 0.01`);
      await key("ArrowDown", "ArrowDown", 40, 1);
      await landed(`Math.abs(parseFloat(document.querySelector(${J(HIT(KEYS.box))})?.style.height) - ${k0.height + (D.EMU_PER_PX / s0h) * 100}) < 0.01`);
      await key("Delete", "Delete", 46);
      await landed(`!document.querySelector(${J(HIT(KEYS.box))})`);
      assert.equal(await app.run(`!!document.querySelector(${J(`${MAIN} .dlv-od-panel`)})`), false, "the pick goes with the shape");
      await app.run(`(document.querySelector(${J(`${MAIN} .dlv-office-deck`)}).focus(), true)`);
      await key("z", "KeyZ", 90, 2);
      await landed(`!!document.querySelector(${J(HIT(KEYS.box))})`);

      // A double click opens the text box's text, following its direction.
      g = await geo(KEYS.box);
      await mouse("mousePressed", g.cx, g.cy, { clickCount: 1 });
      await mouse("mouseReleased", g.cx, g.cy, { clickCount: 1 });
      await mouse("mousePressed", g.cx, g.cy, { clickCount: 2 });
      await mouse("mouseReleased", g.cx, g.cy, { clickCount: 2 });
      await until(`document.activeElement?.matches?.(".dlv-od-edit[dir=auto]")`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-edit`)})`);

      // The filmstrip: the first slide dragged below the third moves there, and stays in view. (Its slides alone: New slide,
      // pinned at the strip's end, is an item of it too.)
      const tiles = () => app.run(`[...document.querySelectorAll(${J(`${MAIN} .dlv-od-film > li:not(.dlv-sp-new-li)`)})].map((li) => { const r = li.querySelector(".dlv-film").getBoundingClientRect(); return { t: li.querySelector(".dlv-film-t").textContent.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })`);
      const before = await tiles();
      assert.deepEqual(before.map((t) => t.t), ["Launch plan", "Second", "Third"]);
      let line = false;
      await drag({ x: before[0].x, y: before[0].y }, { x: before[2].x, y: before[2].y + before[2].h / 2 - 2 }, { beforeUp: async () => (line = await app.run(`!!document.querySelector(${J(`${MAIN} .dlv-od-film > li[data-drop]`)})`)) });
      assert.ok(line, "an insertion line showed while dragging");
      await until(`[...document.querySelectorAll(${J(`${MAIN} .dlv-od-film .dlv-film-t`)})].map((t) => t.textContent.trim()).join("|") === "Second|Third|Launch plan"`);
      assert.equal(await app.run(`document.querySelector(${J(`${MAIN} .dlv-film[aria-current=true] .dlv-film-t`)}).textContent.trim()`), "Launch plan");

      // A phone, a finger: the inspector is a bar that scrolls sideways (never down), the strips too; a picked shape drags by touch.
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await reload();
      await open(decks.phone);
      assert.equal(await app.run(`matchMedia("(pointer: coarse)").matches`), true);
      assert.equal(await app.run(`document.querySelector(${J(`${MAIN} .dlv-film[aria-current=true] .dlv-film-t`)})?.textContent.trim()`), "Launch plan");
      const anyBox = await app.run(`(() => { const hits = [...document.querySelectorAll(${J(`${MAIN} .dlv-od-hit.is-text`)})]; const e = hits.sort((a, b) => parseFloat(b.style.top) - parseFloat(a.style.top))[0]; return e?.dataset.shape ?? null; })()`);
      assert.ok(anyBox, "a text shape on the phone's slide");
      const tap = async (x, y) => {
        await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      g = await geo(anyBox);
      await tap(g.cx, g.cy);
      await until(`!!document.querySelector(${J(`${MAIN} .dlv-od-panel.is-bar[data-scroll-x]`)})`);
      const facts = await app.run(`(() => { const q = (s) => document.querySelector(${J(MAIN)} + " " + s); const bar = q(".dlv-od-panel"); const film = q(".dlv-od-film"); const tools = q(".dlv-office-tools"); const h = q(".dlv-od-handle"); const strip = (e) => e && e.hasAttribute("data-scroll-x") && e.scrollHeight <= e.clientHeight + 1; const small = [...bar.querySelectorAll("button, select, input")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.width < 44 || r.height < 44); }).map((b) => b.getAttribute("aria-label") || b.textContent.trim()); return { bar: strip(bar), film: strip(film), tools: strip(tools), handle: h ? getComputedStyle(h, "::before").width : null, small, overflowX: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
      assert.equal(facts.bar, true, "the inspector bar scrolls sideways, never down");
      assert.equal(facts.film, true, "the filmstrip across the top scrolls sideways, never down");
      assert.equal(facts.tools, true, "the tool row scrolls sideways, never down");
      assert.equal(facts.handle, "44px", "a handle reaches a finger");
      assert.deepEqual(facts.small, [], "every inspector control is a finger's size");
      assert.equal(facts.overflowX, false);
      // #42861: the bar's Arrange is one row of framed rails, no names, a finger's size each, never taller than the bar.
      const arBar = await arrange();
      assert.equal(arBar.mode, "bar");
      assert.deepEqual(arBar.labels, []);
      assert.deepEqual(arBar.groups, ["Position", "Size", "Order"]);
      assert.deepEqual(arBar.small, [], "every Arrange step is 44px or more");
      assert.equal(arBar.overY, false, "the bar never scrolls down");
      assert.ok(arBar.rails.every((r) => r.h >= 44 && r.h <= 45), `each rail is one control high: ${J(arBar.rails)}`);
      // P2-A: a second tap on the picked text shape opens its text (a finger's click comes a task after its release).
      g = await geo(anyBox);
      await tap(g.cx, g.cy);
      await until(`document.activeElement?.matches?.(".dlv-od-edit[dir=auto]")`);
      await key("Escape", "Escape", 27);
      await until(`!document.querySelector(${J(`${MAIN} .dlv-od-edit`)}) && !!document.querySelector(${J(`${MAIN} .dlv-od-sel`)})`);
      // Dragged by touch (the picked shape takes the finger; the page does not pan).
      // The shape's own middle (its frame's), not the hit box's (a finger's 44px at least): a short box gives up its top
      // and bottom handles to the drag on a coarse pointer, so the press there moves it.
      const t0 = await geo(anyBox);
      const frame = await app.run(`(() => { const f = document.querySelector(${J(`${MAIN} .dlv-od-sel`)}); const r = f.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, short: f.dataset.short === "true", handles: [...f.querySelectorAll(".dlv-od-handle")].filter((h) => getComputedStyle(h).display !== "none").map((h) => h.dataset.h) }; })()`);
      assert.equal(frame.short, true, "the seed's text box is short on a phone");
      assert.deepEqual(frame.handles.sort(), ["e", "ne", "nw", "se", "sw", "w"]);
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: frame.x, y: frame.y }] });
      for (let i = 1; i <= 10; i++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: frame.x + 4 * i, y: frame.y - 2 * i }] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await landed(`parseFloat(document.querySelector(${J(HIT(anyBox))})?.style.left) > ${t0.left + 2}`);

      // M5: the filmstrip reorders by touch: the picked slide dragged past the next one's centre lands after it.
      await sleep(400);
      const strip = await app.run(`[...document.querySelectorAll(${J(`${MAIN} .dlv-od-film > li .dlv-film`)})].map((b) => { const r = b.getBoundingClientRect(); return { t: b.querySelector(".dlv-film-t").textContent.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2, current: b.getAttribute("aria-current") === "true" }; })`);
      assert.deepEqual(strip.map((t) => t.t), ["Launch plan", "Second", "Third"]);
      assert.equal(strip[0].current, true);
      const fx = strip[0].x;
      const tx = strip[1].x + 8;
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fx, y: strip[0].y }] });
      for (let i = 1; i <= 12; i++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: fx + ((tx - fx) * i) / 12, y: strip[0].y }] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await until(`[...document.querySelectorAll(${J(`${MAIN} .dlv-od-film .dlv-film-t`)})].map((t) => t.textContent.trim()).join("|") === "Second|Launch plan|Third"`);

      // #42861: an iPad on its side (a finger, the panel beside the slide): the three rails keep one width and both edges,
      // every step 44px or more, nothing running off the panel's side.
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 1024, deviceScaleFactor: 2, mobile: false });
      await reload();
      await open(decks.pad);
      assert.equal(await app.run(`matchMedia("(pointer: coarse)").matches`), true);
      g = await geo(KEYS.box);
      await tap(g.cx, g.cy);
      await until(`!!document.querySelector(${J(`${MAIN} .dlv-od-panel.is-panel .dlv-od-arrange`)})`);
      await sleep(300);
      const arPad = await arrange();
      assert.deepEqual(arPad.labels, ["Position", "Size", "Order"]);
      assert.deepEqual(arPad.small, [], "every Arrange step is 44px or more");
      assert.ok(flush(arPad.rails), `the rails share both edges: ${J(arPad.rails)}`);
      assert.equal(arPad.overX || arPad.aOverX, false, "nothing in the panel runs off its side");
      // Every reload waited for its save: the page never asked before it was left, nor opened a dialog of any kind.
      assert.deepEqual(app.dialogs, []);
    } finally {
      await app.close();
    }
  });
});

// Keeps the seed's bytes honest across runs (a seed the engine changed would move every box).
test("PO-2D: the seed deck is the engine's own and opens editable", { skip: existsSync(WASM) ? false : "no prebuilt pill-office-wasm" }, async () => {
  const { glue } = await engine();
  const b = seedDeck(glue);
  const i = glue.inspect_document(b);
  assert.equal(i.capabilities.level, "editable");
  assert.equal(i.deck.slides.length, 3);
  assert.equal(createHash("sha256").update(b).digest("hex").length, 64);
  assert.deepEqual(boxOf(i.deck, 0, "Three steps to launch").bounds, { x: 914400, y: 4114800, cx: 6400800, cy: 914400 });
});
