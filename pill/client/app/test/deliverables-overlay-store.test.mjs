// The Deliverable Overlay's store: one file open at a time, a newer one in its place letting the older one's opener
// let go (`onClosed`), a slow close never closing a newer one; a picture's `data:` address read as a file here, never
// fetched. And `canStreamCrossOriginPdf`: a PDF on another origin is read by range from its address (https, or this
// machine's), never copied whole into the page first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const O = await load("deliverables/overlayStore");

test("one file at a time: a newer one replaces it and the older one's opener lets go", () => {
  const closed = [];
  const a = O.openDeliverableOverlay({ target: { kind: "page", page: "pag_1" }, onClosed: () => closed.push("a") });
  assert.equal(O.overlayOpen(), true);
  const b = O.openDeliverableOverlay({ target: { kind: "page", page: "pag_2" }, onClosed: () => closed.push("b") });
  assert.ok(b.seq > a.seq);
  assert.deepEqual(closed, ["a"]);
  O.closeDeliverableOverlay(a);
  assert.equal(O.overlayOpen(), true, "a slow close of the older one never closes the newer");
  O.closeDeliverableOverlay(b);
  assert.equal(O.overlayOpen(), false);
  assert.deepEqual(closed, ["a", "b"]);
});

test("a data: address is read as a file of its own: base64 and plain words alike", async () => {
  const png = O.blobOfDataUrl("data:image/png;base64,iVBORw0KGgo=");
  assert.equal(png.type, "image/png");
  assert.deepEqual([...new Uint8Array(await png.arrayBuffer())].slice(0, 4), [0x89, 0x50, 0x4e, 0x47]);
  const svg = O.blobOfDataUrl("data:image/svg+xml,%3Csvg%2F%3E");
  assert.equal(svg.type, "image/svg+xml");
  assert.equal(await svg.text(), "<svg/>");
  assert.equal(O.blobOfDataUrl("blob:https://x/1"), null);
});

test("focus goes back to the first opener: a file opened in another's place (a gallery's Next) keeps it (P2-4)", () => {
  class El {
    constructor(name) {
      this.name = name;
    }
    closest() {
      return null;
    }
  }
  const had = { document: globalThis.document, HTMLElement: globalThis.HTMLElement };
  const chip = new El("chip");
  const next = new El("next");
  globalThis.HTMLElement = El;
  globalThis.document = { activeElement: chip, body: {} };
  try {
    const a = O.openDeliverableOverlay({ target: { kind: "page", page: "pag_1" } });
    assert.equal(a.opener, chip, "what had focus as it opened");
    globalThis.document.activeElement = next;
    const b = O.openDeliverableOverlay({ target: { kind: "page", page: "pag_2" } });
    assert.equal(b.opener, chip, "stepped: still the first opener, never the Next it was stepped with");
    O.closeDeliverableOverlay(b);
    globalThis.document.activeElement = globalThis.document.body;
    const c = O.openDeliverableOverlay({ target: { kind: "page", page: "pag_3" } });
    assert.equal(c.opener, null, "the page's body is no opener");
    O.closeDeliverableOverlay(c);
  } finally {
    globalThis.document = had.document;
    globalThis.HTMLElement = had.HTMLElement;
  }
});
