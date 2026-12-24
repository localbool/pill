// The shell's one reading of typing (`shell/typing.ts`), shared by the sidebar's Cmd/Ctrl+\, a reload by itself
// (`Update.tsx`), What's New coming up by itself (`WhatsNew.tsx`), a toast's Undo (`kit/Toast.tsx`) and the PDF view's
// and editor's keys (`PdfAdapter.tsx`, `pdfEditController.ts`); and the sidebar's chord, never with Shift alone
// (`sidebarResize.ts` `isToggleShortcut`: Cmd/Ctrl+Shift+\ is the split pane's).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const R = await load("shell/sidebarResize");

// Just enough of the DOM's element classes for `instanceof`, and `closest` walking up as the DOM's does: the mark, a tag,
// or `contenteditable` as it is written.
const hits = (n, part) => {
  if (part === "[data-autofocused]") return n.autofocused;
  const editable = /^\[contenteditable='(.*)'\]$/.exec(part);
  if (editable) return n.attrs.contenteditable === editable[1];
  assert.match(part, /^[a-z]+$/, `a selector this stand-in reads: ${part}`);
  return n.tag === part.toUpperCase();
};
class El {
  constructor(props = {}, parent = null) {
    Object.assign(this, { parent, attrs: {}, autofocused: false, isContentEditable: false }, props);
  }
  closest(sel) {
    for (let n = this; n; n = n.parent) if (sel.split(",").some((part) => hits(n, part.trim()))) return n;
    return null;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
}
class Area extends El {
  constructor(props = {}, parent = null) {
    super({ tag: "TEXTAREA", readOnly: false, disabled: false, ...props }, parent);
  }
}
class Input extends El {
  constructor(type, props = {}, parent = null) {
    super({ tag: "INPUT", type, readOnly: false, disabled: false, ...props }, parent);
  }
}
class Select extends El {
  constructor(props = {}, parent = null) {
    super({ tag: "SELECT", disabled: false, ...props }, parent);
  }
}
const keep = { HTMLElement: globalThis.HTMLElement, HTMLInputElement: globalThis.HTMLInputElement, HTMLTextAreaElement: globalThis.HTMLTextAreaElement, HTMLSelectElement: globalThis.HTMLSelectElement };
Object.assign(globalThis, { HTMLElement: El, HTMLInputElement: Input, HTMLTextAreaElement: Area, HTMLSelectElement: Select });
const body = new El();
const doc = { body };
const own = (el) => Object.assign(el, { ownerDocument: doc });
const T = await load("shell/typing");
test.after(() => Object.assign(globalThis, keep));

test("isToggleShortcut: Cmd or Ctrl with a backslash, never with Shift alone (the split pane's), Option or AltGr kept", () => {
  for (const mod of [{ metaKey: true, ctrlKey: false }, { metaKey: false, ctrlKey: true }]) {
    const name = mod.metaKey ? "Cmd" : "Ctrl";
    assert.equal(R.isToggleShortcut({ ...mod, key: "\\" }, false), true, `${name}+\\`);
    assert.equal(R.isToggleShortcut({ ...mod, shiftKey: false, key: "\\", code: "Backslash" }, false), true, `${name}+\\, Shift up`);
    assert.equal(R.isToggleShortcut({ ...mod, shiftKey: true, key: "\\" }, false), false, `${name}+Shift+\\ by its character`);
    assert.equal(R.isToggleShortcut({ ...mod, shiftKey: true, key: "|", code: "Backslash" }, false), false, `${name}+Shift+\\ by its place`);
    assert.equal(R.isToggleShortcut({ ...mod, shiftKey: true, key: "\\", code: "Backslash" }, false), false, `${name}+Shift+\\, both`);
    // A layout whose backslash needs Option or AltGr (Alt held), or gives another character at the key's place.
    assert.equal(R.isToggleShortcut({ ...mod, altKey: true, key: "\\", code: "IntlBackslash" }, false), true, `${name}+Option/AltGr \\`);
    assert.equal(R.isToggleShortcut({ ...mod, altKey: true, key: "«", code: "Backslash" }, false), true, `${name}+Option at the key's place`);
    // A layout whose backslash takes Option (or AltGr) and Shift together: Shift with Alt is the layout's, not the split's.
    assert.equal(R.isToggleShortcut({ ...mod, altKey: true, shiftKey: true, key: "\\", code: "Digit7" }, false), true, `${name}+Option+Shift \\ (a layout's)`);
    assert.equal(R.isToggleShortcut({ ...mod, altKey: false, shiftKey: true, key: "\\", code: "Digit7" }, false), false, `${name}+Shift \\ without Alt`);
    assert.equal(R.isToggleShortcut({ ...mod, key: "\\" }, true), false, `${name}+\\ while typing`);
  }
  assert.equal(R.isToggleShortcut({ metaKey: false, ctrlKey: false, shiftKey: false, key: "\\" }, false), false, "a bare backslash");
});

test("typingIn: nothing, the page, and words that took the focus on their own are no one's typing", () => {
  assert.equal(T.typingIn(null), false);
  assert.equal(T.typingIn(undefined), false);
  assert.equal(T.typingIn(own(body)), false, "the body");
  assert.equal(T.typingIn({ isContentEditable: true }), false, "not an element");
  assert.equal(T.typingIn(own(new Area({ autofocused: true }))), false, "untouched words, the mark on themselves");
  const wrap = new El({ autofocused: true });
  assert.equal(T.typingIn(own(new El({ isContentEditable: true }, wrap))), false, "untouched words, the mark on an ancestor");
  assert.equal(T.typingIn(own(new Input("text", {}, wrap))), false);
});

test("typingIn: a textarea, a typed input, editable words or a textbox take words; read-only, disabled and non-typed inputs do not", () => {
  assert.equal(T.typingIn(own(new Area())), true, "textarea");
  assert.equal(T.typingIn(own(new Area({ readOnly: true }))), false, "read-only textarea");
  assert.equal(T.typingIn(own(new Area({ disabled: true }))), false, "disabled textarea");
  for (const type of ["text", "search", "email", "url", "tel", "number", "password"]) {
    assert.ok(T.TYPED_INPUT_TYPES.has(type), type);
    assert.equal(T.typingIn(own(new Input(type))), true, type);
    assert.equal(T.typingIn(own(new Input(type, { readOnly: true }))), false, `read-only ${type}`);
    assert.equal(T.typingIn(own(new Input(type, { disabled: true }))), false, `disabled ${type}`);
  }
  for (const type of ["checkbox", "radio", "button", "range", "submit", "color", "file"]) assert.equal(T.typingIn(own(new Input(type))), false, type);
  assert.equal(T.typingIn(own(new El({ isContentEditable: true }))), true, "contenteditable");
  assert.equal(T.typingIn(own(new El({ attrs: { role: "textbox" } }))), true, 'role="textbox"');
  assert.equal(T.typingIn(own(new Select())), false, "a select takes no words");
  assert.equal(T.typingIn(own(new El({ tag: "BUTTON" }))), false, "a button");
});

test("isTypingActive: the focus read through open shadow roots", () => {
  assert.equal(T.isTypingActive({ activeElement: null }), false);
  assert.equal(T.isTypingActive({ activeElement: own(body) }), false);
  assert.equal(T.isTypingActive({ activeElement: own(new Area()) }), true);
  // A field inside a host's open shadow root (two deep): the host alone is no field, what has the focus in it is.
  const field = own(new Input("text"));
  const inner = own(new El({ shadowRoot: { activeElement: field } }));
  const host = own(new El({ shadowRoot: { activeElement: inner } }));
  assert.equal(T.typingIn(host), false, "the host, as document.activeElement says it");
  assert.equal(T.isTypingActive({ activeElement: host }), true, "through the shadow roots");
  const box = own(new Input("checkbox"));
  assert.equal(T.isTypingActive({ activeElement: own(new El({ shadowRoot: { activeElement: box } })) }), false, "a checkbox in a shadow root");
  const untouched = own(new Area({ autofocused: true }));
  assert.equal(T.isTypingActive({ activeElement: own(new El({ shadowRoot: { activeElement: untouched } })) }), false, "untouched words in a shadow root");
  // With no document at all (a worker, a test without one), no one types.
  assert.equal(T.isTypingActive(undefined), false);
});

test("typingIn with includeSelect (a toast's Undo): a select keeps its keys unless disabled; the rest reads as without it", () => {
  const on = { includeSelect: true };
  assert.equal(T.typingIn(own(new Select()), on), true, "a select");
  assert.equal(T.typingIn(own(new Select({ disabled: true })), on), false, "a disabled select");
  assert.equal(T.typingIn(own(new Select()), { includeSelect: false }), false, "off");
  assert.equal(T.typingIn(own(new Area()), on), true, "textarea");
  assert.equal(T.typingIn(own(new Area({ readOnly: true })), on), false, "read-only textarea");
  assert.equal(T.typingIn(own(new Area({ autofocused: true })), on), false, "untouched words");
  assert.equal(T.typingIn(own(new Input("checkbox")), on), false, "a checkbox");
  assert.equal(T.typingIn(own(new El({ tag: "BUTTON" })), on), false, "a button");
});

test("typingIn with anyField (the PDF's keys): any field in any state, and anything inside editable words", () => {
  const any = { anyField: true };
  for (const type of ["text", "number", "checkbox", "radio", "range", "color", "file"]) assert.equal(T.typingIn(own(new Input(type)), any), true, type);
  assert.equal(T.typingIn(own(new Select()), any), true, "a select");
  assert.equal(T.typingIn(own(new Input("text", { readOnly: true })), any), true, "a read-only field: Delete there is not the page's");
  assert.equal(T.typingIn(own(new Area({ disabled: true })), any), true, "a disabled textarea");
  assert.equal(T.typingIn(own(new Area({ autofocused: true })), any), true, "untouched words: Undo there is not the PDF's");
  for (const as of ["true", ""]) {
    const words = own(new El({ tag: "DIV", attrs: { contenteditable: as } }));
    assert.equal(T.typingIn(words, any), true, `contenteditable="${as}"`);
    assert.equal(T.typingIn(own(new El({ tag: "SPAN" }, words)), any), true, `inside contenteditable="${as}"`);
  }
  assert.equal(T.typingIn(own(new El({ tag: "DIV", attrs: { contenteditable: "false" } })), any), false, 'contenteditable="false"');
  assert.equal(T.typingIn(own(new El({ tag: "BUTTON" })), any), false, "a button");
  assert.equal(T.typingIn(own(body), any), false, "the body");
});

test("typingIn: an event's target that is no element (the window, the document), or none, is no field, whatever is asked", () => {
  for (const opts of [undefined, {}, { includeSelect: true }, { anyField: true }, { includeSelect: true, anyField: true }])
    for (const target of [null, undefined, new EventTarget(), doc]) assert.equal(T.typingIn(target, opts), false, JSON.stringify(opts));
});

test("isTypingActive: its options reach the field inside open shadow roots", () => {
  const within = (field) => ({ activeElement: own(new El({ shadowRoot: { activeElement: own(new El({ shadowRoot: { activeElement: own(field) } })) } })) });
  assert.equal(T.isTypingActive(within(new Select())), false);
  assert.equal(T.isTypingActive(within(new Select()), { includeSelect: true }), true);
  assert.equal(T.isTypingActive(within(new Select({ disabled: true })), { includeSelect: true }), false);
  assert.equal(T.isTypingActive(within(new Input("checkbox"))), false);
  assert.equal(T.isTypingActive(within(new Input("checkbox")), { anyField: true }), true);
  assert.equal(T.isTypingActive(undefined, { includeSelect: true, anyField: true }), false, "no document");
});

test("every key the PDF view and its editor hear asks for any field: a form's checkbox or a read-only field keeps its keys", () => {
  for (const [file, calls] of [["adapters/PdfAdapter.tsx", 1], ["pdf/pdfEditController.ts", 2]]) {
    const src = readFileSync(new URL(`../src/deliverables/${file}`, import.meta.url), "utf8");
    assert.deepEqual([...src.matchAll(/\btypingIn\(([^)]*)\)/g)].map((m) => m[1]), Array(calls).fill("e.target, { anyField: true }"), file);
  }
});
