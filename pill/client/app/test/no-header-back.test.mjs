// No header, bar or file bar draws a back glyph (wiki ux/structured-breadcrumbs): a screen's way up is its trail
// (kit/Crumbs.tsx), and Back is the system's (a swipe, a key, the browser's). Read from the source: every place the app
// draws the glyph is listed here with what it does instead. A new one fails: draw a trail, or say why it is no way back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** The documented sites that navigate nowhere (inventory, "Kept: not navigation"): how many in each file, and why. */
const KEPT = {
  "asks/ReviewQueueBar.tsx": [1, "the previous ask: a step along a queue"],
  "deliverables/CompareView.tsx": [1, "the previous change: a step through changes"],
  "deliverables/adapters/PdfAdapter.tsx": [1, "the previous page"],
  "settings/Overlay.tsx": [1, "the previous page of a table"],
  "thread/Versions.tsx": [2, "the previous and the next version (one glyph, turned)"],
  "deliverables/DeliverableSurface.tsx": [2, "back to the latest revision: the revision changes, not the screen"],
  "kit/ContextMenu.tsx": [1, "out of a submenu"],
  "deliverables/office/DocumentEditor.tsx": [1, "out of a submenu"],
  "deliverables/office/SpreadsheetEditor.tsx": [1, "out of a submenu"],
  "deliverables/office/PresentationEditor.tsx": [1, "out of a submenu"],
  "settings/integrations/SetupFields.tsx": [1, "the other way to sign in: a form swapped in place"],
  "search/Search.tsx": [1, "leaves the phone's Search, a modal, or its move step"],
  "thread/search/OriginReturnStrip.tsx": [1, "ends a search session, and says so in words"],
  "onboarding/flow/Room.tsx": [1, "the previous step of setup"],
};
/** The system's own Back, in no header, and the lists of marks that turn right to left. */
const SYSTEM = {
  "search/commands.ts": [1, "the palette's row that runs the keyboard's Back"],
  "shell/swipeBack.ts": [2, "the mark under a finger's edge swipe, and which way it turns"],
  "turns.ts": [1, "the marks that turn"],
  "deliverables/adapters/shared.tsx": [1, "the marks that turn, in a file's own frame"],
  "sidebar-pages/icons.ts": [1, "a View's own icon set (`chevron-left`), drawn inside the View's frame"],
};
/** A View's detail pane, inside its frame, has no trail of the app's: on a phone the kit gives it a Back of its own. That one name, in the kit's own files alone. */
const VIEW_BACK = { name: "u-bar-back", files: ["sidebar-pages/lint.ts", "sidebar-pages/ui.ts", "sidebar-pages/kit.css"] };

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
/** The plain arrow the same way (`i-arrow-l`), which would read as a Back in a header: each a step or a move, never one. */
const ARROWS = {
  "deliverables/DeliverableOverlay.tsx": [1, "the previous file of a gallery"],
  "deliverables/office/PresentationEditor.tsx": [3, "a slide or a shape moved a step left"],
  "terminal/deck.ts": [1, "the left arrow key on a phone's key row"],
  "turns.ts": [1, "the marks that turn"],
  "deliverables/adapters/shared.tsx": [1, "the marks that turn, in a file's own frame"],
};
const BACK = /["'`]#?i-back["'`]|\bi="back"|["'`]#?bi-back["'`]/g;
const ARROW = /["'`]#?i-arrow-l["'`]/g;
/** Each file's glyphs: the sprite's by its name, and the board's own set's. */
const sites = (glyph = BACK) => {
  const out = {};
  for (const f of files(SRC)) {
    const n = (code(readFileSync(f, "utf8")).match(glyph) ?? []).length;
    if (n) out[relative(SRC, f)] = n;
  }
  return out;
};

test("every back glyph in the app is one of the 16 that are no way back, or the system's own", () => {
  const all = { ...KEPT, ...SYSTEM };
  assert.deepEqual(sites(), Object.fromEntries(Object.entries(all).map(([f, [n]]) => [f, n])));
  assert.equal(Object.values(KEPT).reduce((sum, [n]) => sum + n, 0), 16);
});

test("a plain arrow left is a step along something or a move, listed here, never a way back", () => {
  assert.deepEqual(sites(ARROW), Object.fromEntries(Object.entries(ARROWS).map(([f, [n]]) => [f, n])));
});

test("what drew a header's Back is gone: its classes, its rules, the page's props", () => {
  const css = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? css(join(dir, e.name)) : e.name.endsWith(".css") ? [join(dir, e.name)] : []));
  const GONE = /\b(sh-back|u-bar-back|akv-bk|akv-bkw|ccback|iac-back|wk-back|wk-cback|dlv-back|fx-crumbs?|u-more-back|u-sheet-bk|bk-on|wideBack|wideDetailBack|setUpPlace|deskBack|headerBackShown)\b/;
  // (`.bk`, the class every one of them had: as a rule or a selector names it.)
  const BK = /(?<![\w-])\.bk\b/;
  const left = [...files(SRC), ...css(SRC)].flatMap((f) => {
    let text = code(readFileSync(f, "utf8"));
    if (VIEW_BACK.files.includes(relative(SRC, f))) text = text.replace(new RegExp(`(?<![\\w-])${VIEW_BACK.name}(?![\\w-])`, "g"), "");
    const hit = text.match(GONE) ?? text.match(BK);
    return hit ? [`${relative(SRC, f)}: ${hit[0]}`] : [];
  });
  assert.deepEqual(left, []);
});

test("the trail is drawn from kit/Crumbs, never through the kit's index", () => {
  assert.doesNotMatch(readFileSync(join(SRC, "kit/index.ts"), "utf8"), /Crumbs/);
  assert.doesNotMatch(code(readFileSync(join(SRC, "route.ts"), "utf8")), /from "\.\/shell\/breadcrumbs"/);
});
