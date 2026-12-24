// Sidebar Pages (S3): `pill.ui.kanban`'s `Move to…`, the way to move a card with no drag (keys, touch, assistive
// tech: WCAG 2.2 SC 2.5.7). A `[data-kanban-move]` control in a card, or `moveTo(card)`, asks the app's own picker
// (`pill.select`) for one of the other columns and tells `onMove` the way a drag does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";
import { Doc, El, FakeEvent, flush } from "./sidebar-pages-dom.mjs";

const { makeUi } = await load("sidebar-pages/ui");
const ui = makeUi();

/** One compound selector (`tag.class[attr][attr="v"]`) against one element. */
function compound(el, c) {
  const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(c);
  if (!m) throw new Error(`the stand-in DOM cannot match ${c}`);
  if (m[1] && el.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
  for (const cls of m[2].split(".").filter(Boolean)) if (!el.classList.contains(cls)) return false;
  for (const a of m[3].match(/\[[^\]]+\]/g) ?? []) {
    const [, name, val] = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(a);
    if (!el.hasAttribute(name)) return false;
    if (val !== undefined && el.getAttribute(name) !== val) return false;
  }
  return true;
}

/** Selector lists with descendant parts, as the kanban helper writes them. */
function matchesSel(el, sel) {
  return sel.split(",").some((s) => {
    const parts = s.trim().split(/\s+/);
    if (!compound(el, parts.at(-1))) return false;
    let at = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (at && !compound(at, parts[i])) at = at.parentElement;
      if (!at) return false;
      at = at.parentElement;
    }
    return true;
  });
}

class RichEl extends El {
  closest(sel) {
    for (let at = this; at; at = at.parentElement) if (matchesSel(at, sel)) return at;
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => (matchesSel(c, sel) && out.push(c), walk(c)));
    walk(this);
    return out;
  }
  contains(n) {
    for (let at = n; at; at = at.parentElement) if (at === this) return true;
    return false;
  }
}

function board({ select } = {}) {
  const doc = new Doc();
  doc.createElement = (tag) => new RichEl(doc, tag);
  const asked = [];
  doc.defaultView = select === null ? {} : { pill: { select: (o) => (asked.push(o), select ? select(o) : Promise.resolve(null)) } };
  const el = (tag, attrs = {}, text = "", ...kids) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k === "class" ? (e.className = v) : e.setAttribute(k, v);
    if (text) e.textContent = text;
    e.append(...kids);
    return e;
  };
  const moveBtn = el("button", { "data-kanban-move": "" }, "Move");
  const moveSpan = el("span", { "data-kanban-move": "" }, "Move");
  const root = el(
    "div",
    { class: "u-kanban" },
    "",
    el("div", { class: "u-kanban-seg" }, "", el("button", { "data-col": "todo" }, "To do"), el("button", { "data-col": "doing" }, "Doing")),
    el("section", { class: "u-kcol", "data-col": "todo" }, "", el("header", {}, "To do"), el("article", { class: "u-kcard", "data-id": "c1" }, "Fix the build", moveBtn), el("article", { class: "u-kcard", "data-id": "c2" }, "Write notes", moveSpan)),
    el("section", { class: "u-kcol", "data-col": "doing", "data-label": "In progress" }, "", el("header", {}, "Doing")),
    el("section", { class: "u-kcol", "data-col": "done" }, "", el("header", {}, "  Done \n")),
  );
  doc.body.append(root);
  const moves = [];
  const k = ui.kanban(root, { onMove: (...a) => moves.push(a) });
  return { doc, root, k, moves, asked, moveBtn, moveSpan };
}

test("moveTo asks the app's picker for one of the other columns, and tells onMove as a drag does", async () => {
  const b = board({ select: async () => "done" });
  assert.equal(typeof b.k.moveTo, "function");
  assert.equal(await b.k.moveTo("c1"), "done");
  assert.deepEqual(b.asked, [{ title: "Move to", options: [{ id: "doing", label: "Doing" }, { id: "done", label: "Done" }] }], "the card's own column is not offered");
  assert.deepEqual(b.moves, [["c1", "done", null]], "card, column, and null: the end of the column");
});

test("what the picker answers: an id, { id } or a list; nothing, the same column or an unknown one moves nothing", async () => {
  for (const [answer, want] of [
    [{ id: "doing" }, "doing"],
    [["done"], "done"],
    [null, null],
    ["todo", null],
    ["nope", null],
    [{ id: 3 }, null],
  ]) {
    const b = board({ select: async () => answer });
    assert.equal(await b.k.moveTo("c2"), want, JSON.stringify(answer));
    assert.deepEqual(b.moves, want ? [["c2", want, null]] : []);
  }
});

test("a [data-kanban-move] control: a click, or Enter / Space on one that is not a button", async () => {
  const b = board({ select: async () => "doing" });
  const click = new FakeEvent("click", { target: b.moveBtn });
  b.root.dispatchEvent(click);
  assert.ok(click.defaultPrevented);
  await flush();
  assert.deepEqual(b.moves, [["c1", "doing", null]]);

  // A <button> turns Enter into a click itself: its keydown is left alone (no second ask).
  b.root.dispatchEvent(new FakeEvent("keydown", { key: "Enter", target: b.moveBtn }));
  await flush();
  assert.equal(b.asked.length, 1);

  // Any other control is given a role and a tab stop, and the keys.
  assert.equal(b.moveSpan.getAttribute("role"), "button");
  assert.equal(b.moveSpan.getAttribute("tabindex"), "0");
  assert.equal(b.moveBtn.getAttribute("role"), null, "a button is already one");
  for (const key of ["Enter", " "]) {
    const e = new FakeEvent("keydown", { key, target: b.moveSpan });
    b.root.dispatchEvent(e);
    assert.ok(e.defaultPrevented, key);
  }
  b.root.dispatchEvent(new FakeEvent("keydown", { key: "a", target: b.moveSpan }));
  await flush();
  assert.deepEqual(b.moves.slice(1), [["c2", "doing", null], ["c2", "doing", null]]);
  assert.equal(b.asked.length, 3);
});

test("no picker, a closed picker or an unknown card: nothing moves, and a click never throws", async () => {
  const none = board({ select: null });
  await assert.rejects(none.k.moveTo("c1"), /pill\.select/);
  none.root.dispatchEvent(new FakeEvent("click", { target: none.moveBtn }));
  await flush();
  assert.deepEqual(none.moves, []);

  const closed = board({ select: () => Promise.reject(new Error("closed")) });
  closed.root.dispatchEvent(new FakeEvent("click", { target: closed.moveBtn }));
  await flush();
  assert.deepEqual(closed.moves, []);

  const b = board({ select: async () => "done" });
  await assert.rejects(b.k.moveTo("c9"), /no card/);
  assert.equal(b.asked.length, 0);
});

test("the column switcher still switches, and destroy lets go of both", async () => {
  const b = board();
  const seg = b.root.querySelectorAll(".u-kanban-seg [data-col]")[1];
  b.root.dispatchEvent(new FakeEvent("click", { target: seg }));
  const cols = b.root.querySelectorAll(".u-kcol");
  assert.deepEqual(cols.map((c) => c.getAttribute("data-active")), ["false", "true", "false"]);
  assert.equal(seg.getAttribute("aria-pressed"), "true");
  b.k.destroy();
  assert.equal(b.root.count("click"), 0);
  assert.equal(b.root.count("keydown"), 0);
});

// Where the browser starts no drag of its own (iPadOS Safari, its home-screen app, a phone): a card drags on its pointer
// (waves/active #26877). A mouse or a trackpad after 10px, a finger once held still 350ms; the column under the pointer
// is marked as a drag's is, and the release tells `onMove` as a drop does. A drag the browser does start, Escape and a
// cancelled pointer let it go; a quick finger is a scroll; a press on `Move to…` is that control's.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
/** The board with a point-to-column map for `elementFromPoint`: x under 100 is To do, under 200 Doing, else Done. */
function pointerBoard() {
  const b = board();
  const cols = b.root.querySelectorAll(".u-kcol");
  b.doc.elementFromPoint = (x) => (x < 100 ? cols[0] : x < 200 ? cols[1] : cols[2]);
  b.cards = b.root.querySelectorAll(".u-kcard[data-id]");
  b.cols = cols;
  b.drops = () => cols.map((c) => c.getAttribute("data-drop"));
  const at = (type, x, y, more = {}) => new FakeEvent(type, { pointerId: 7, pointerType: "mouse", button: 0, isPrimary: true, clientX: x, clientY: y, ...more });
  b.down = (target, x, y, more) => b.root.dispatchEvent(Object.assign(at("pointerdown", x, y, more), { target }));
  b.move = (x, y, more) => b.doc.dispatchEvent(at("pointermove", x, y, more));
  b.up = (x, y, more) => b.doc.dispatchEvent(at("pointerup", x, y, more));
  return b;
}

test("a card dragged on a trackpad's pointer (no drag of the browser's own) moves to the column it is let go over", async () => {
  const b = pointerBoard();
  b.down(b.cards[0], 50, 30);
  b.move(53, 31);
  assert.equal(b.cards[0].getAttribute("data-dragging"), null, "a 3px wobble is still a press");
  b.move(150, 40);
  assert.equal(b.cards[0].getAttribute("data-dragging"), "true", "lifted past 10px");
  assert.deepEqual(b.drops(), [null, "true", null], "the column under the pointer marked");
  b.move(250, 40);
  assert.deepEqual(b.drops(), [null, null, "true"], "one column marked at a time");
  b.up(250, 100);
  assert.deepEqual(b.moves, [["c1", "done", null]], "told as a drop is: the card, the column, the card it now sits before");
  assert.equal(b.cards[0].getAttribute("data-dragging"), null);
  assert.deepEqual(b.drops(), [null, null, null], "no mark left");
  // Its release is no click on what it ended over.
  const click = new FakeEvent("click", { target: b.cards[1] });
  b.doc.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, "the click a drag ends in is swallowed");

  step("within its own column, above a card: before it");
  b.down(b.cards[1], 50, 30);
  b.move(50, 60);
  b.up(50, 0);
  assert.deepEqual(b.moves.at(-1), ["c2", "todo", "c1"]);
});

test("a finger held 350ms drags a card; a quick finger scrolls; the browser's own drag, Escape or a cancel let it go", async () => {
  const b = pointerBoard();
  const finger = { pointerType: "touch" };
  step("a quick finger: no drag, nothing moved");
  b.down(b.cards[0], 50, 30, finger);
  b.move(50, 80, finger);
  await sleep(400);
  b.move(150, 80, finger);
  b.up(150, 80, finger);
  assert.equal(b.cards[0].getAttribute("data-dragging"), null);
  assert.deepEqual(b.moves, []);

  step("held, then moved: dragged, and the board is not scrolled under it");
  b.down(b.cards[0], 50, 30, finger);
  await sleep(400);
  const tm = new FakeEvent("touchmove", { cancelable: true });
  b.root.dispatchEvent(tm);
  assert.equal(tm.defaultPrevented, true, "a held finger's move is refused as a pan");
  b.move(150, 40, finger);
  assert.deepEqual(b.drops(), [null, "true", null]);
  b.up(150, 100, finger);
  assert.deepEqual(b.moves, [["c1", "doing", null]]);

  for (const [what, end] of [
    ["the browser's own drag", () => b.doc.dispatchEvent(new FakeEvent("dragstart"))],
    ["Escape", () => b.doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape" }))],
    ["a cancelled pointer", () => b.doc.dispatchEvent(new FakeEvent("pointercancel", { pointerId: 7 }))],
  ]) {
    step(`${what} lets it go`);
    b.down(b.cards[1], 50, 30);
    b.move(250, 40);
    assert.equal(b.cards[1].getAttribute("data-dragging"), "true");
    end();
    assert.equal(b.cards[1].getAttribute("data-dragging"), null);
    assert.deepEqual(b.drops(), [null, null, null]);
    b.up(250, 40);
    assert.equal(b.moves.length, 1, `nothing moved after ${what}`);
  }

  step("a press on Move to… is that control's, never a drag");
  b.down(b.moveBtn, 50, 30);
  b.move(250, 40);
  assert.equal(b.cards[0].getAttribute("data-dragging"), null);
  b.up(250, 40);
  assert.equal(b.moves.length, 1);

  step("destroy lets go of the pointer too");
  b.k.destroy();
  assert.equal(b.root.count("pointerdown"), 0);
  assert.equal(b.root.count("touchmove"), 0);
});

test("a lost mouse release lets the card go; only its own pointer's cancel ends it; a drop never leaves the board's drag stuck", async () => {
  const b = pointerBoard();
  step("a mouse whose release was lost: its next move, no button down, lets go and moves nothing");
  b.down(b.cards[0], 50, 30, { buttons: 1 });
  b.move(150, 40, { buttons: 1 });
  assert.equal(b.cards[0].getAttribute("data-dragging"), "true");
  b.move(250, 40, { buttons: 0 });
  assert.equal(b.cards[0].getAttribute("data-dragging"), null);
  assert.deepEqual(b.drops(), [null, null, null]);
  b.up(250, 40, { buttons: 0 });
  assert.deepEqual(b.moves, []);

  step("another pointer's cancel leaves the drag alone");
  b.down(b.cards[0], 50, 30, { buttons: 1 });
  b.move(150, 40, { buttons: 1 });
  b.doc.dispatchEvent(new FakeEvent("pointercancel", { pointerId: 99 }));
  assert.equal(b.cards[0].getAttribute("data-dragging"), "true");
  b.up(150, 100, { buttons: 0 });
  assert.deepEqual(b.moves, [["c1", "doing", null]]);

  step("an HTML drop whose dragend never reaches the board: the next pointer press still drags");
  b.root.dispatchEvent(new FakeEvent("dragstart", { target: b.cards[1] }));
  b.root.dispatchEvent(new FakeEvent("drop", { target: b.cols[2], clientY: 100 }));
  assert.equal(b.cards[1].getAttribute("data-dragging"), null, "let go on the drop");
  b.down(b.cards[1], 50, 30, { buttons: 1 });
  b.move(150, 40, { buttons: 1 });
  assert.equal(b.cards[1].getAttribute("data-dragging"), "true", "the pointer's drag is not refused");
  b.up(150, 100, { buttons: 0 });
  assert.equal(b.moves.at(-1)[0], "c2");
});
