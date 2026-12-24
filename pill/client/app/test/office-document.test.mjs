// PO-1B's built-in document editor, with no page: the engine's drawn blocks matched to the blocks `crates/office`
// numbers (only where the text reads the same, so the runs cover exactly the text edits count in), runs as checked
// styles, a selection's formatting, a table's previewed cells, the outline, kept places, paragraph splits; and the
// view read as source for what it must (and must never) hold.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "./ts.mjs";

const [M] = await loadMany(["deliverables/office/docModel"]);

const HERE = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(HERE, "../src/deliverables/office");
const code = (name) =>
  readFileSync(resolve(OFFICE, name), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const para = (i, text, style_id = null) => ({ block_index: i, kind: "paragraph", style_id, text });
const tbl = (i) => ({ block_index: i, kind: "table", style_id: null, text: "a\tb" });
const ep = (text, s = {}, extra = {}) => ({ t: "p", runs: [{ t: "text", text, s }], ...extra });

test("engine blocks are taken only where their text reads the same, and the lists stay in step", () => {
  const blocks = [para(0, "Title"), tbl(1), para(2, "Body"), para(3, "Changed"), para(4, "End")];
  const engine = [ep("Title"), { t: "tbl", rows: [] }, ep("Body"), ep("Different"), { t: "sect" }, ep("End")];
  const out = M.alignBlocks(blocks, engine);
  assert.equal(out.length, 5);
  assert.equal(out[0], engine[0]);
  assert.equal(out[1], engine[1]);
  assert.equal(out[2], engine[2]);
  assert.equal(out[3], null, "a paragraph that reads differently draws its plain text");
  assert.equal(out[4], engine[5], "section breaks are skipped; the mismatch consumed one paragraph only");
});

test("an extra engine paragraph is looked past; a missing one leaves the rest matched", () => {
  const blocks = [para(0, "A"), para(1, "B"), para(2, "C")];
  const extra = [ep("A"), ep("(split)"), ep("B"), ep("C")];
  assert.deepEqual(M.alignBlocks(blocks, extra).map((b) => b && b.runs[0].text), ["A", "B", "C"]);
  const short = [ep("A"), ep("C")];
  assert.deepEqual(M.alignBlocks(blocks, short).map((b) => b && b.runs[0].text), ["A", null, "C"]);
  assert.deepEqual(M.alignBlocks(blocks, []), [null, null, null]);
});

test("a tracked deletion is not the paragraph's text: matching and drawing leave it out", () => {
  const block = { t: "p", runs: [{ t: "text", text: "Keep " }, { t: "text", text: "gone", tc: { k: "del" } }, { t: "text", text: "this", s: { b: true } }] };
  assert.equal(M.alignBlocks([para(0, "Keep this")], [block])[0], block);
  assert.deepEqual(M.shownRuns(block), [
    { text: "Keep ", css: "" },
    { text: "this", css: "font-weight:700" },
  ]);
  assert.deepEqual(M.shownRuns(null), []);
});

test("run styles: weight, slant, lines and a checked colour only", () => {
  assert.equal(M.runCss({ b: true, i: true, u: "single", strike: true, color: "1F4E79" }), "font-weight:700;font-style:italic;text-decoration:underline line-through;color:#1F4E79");
  assert.equal(M.runCss({ u: "none" }), "");
  assert.equal(M.runCss({ color: "#abcdef" }), "color:#abcdef");
  for (const bad of ["red;background:url(x)", "auto", "12345", "expression(1)"]) assert.equal(M.runCss({ color: bad }), "", bad);
  assert.equal(M.runCss(undefined), "");
});

test("a selection shows a format pressed only when all of it has it", () => {
  const b = { t: "p", runs: [{ t: "text", text: "Bold", s: { b: true } }, { t: "text", text: " plain", s: {} }] };
  assert.equal(M.selectionFormat(b, 0, 4).bold, true);
  assert.equal(M.selectionFormat(b, 2, 6).bold, false);
  assert.equal(M.selectionFormat(b, 6, 2).bold, false, "either direction");
  assert.equal(M.selectionFormat(b, 0, 0).bold, false, "an empty range is the whole paragraph");
  assert.equal(M.selectionFormat({ t: "p", runs: [{ t: "text", text: "x", s: { u: "double", dstrike: true } }] }, 0, 0).underline, true);
  assert.equal(M.selectionFormat({ t: "p", runs: [{ t: "text", text: "x", s: { u: "double", dstrike: true } }] }, 0, 0).strike, true);
  assert.equal(M.selectionFormat(null, 0, 1), null);
  assert.equal(M.selectionFormat({ t: "p", runs: [] }, 0, 1), null);
});

test("table cells past the engine's preview are shown empty and not editable", () => {
  const grid = M.tableGrid({ block_index: 1, rows: 3, cols: 2, preview: [["a", "b"], ["c"]] });
  assert.deepEqual(grid, [
    ["a", "b"],
    ["c", null],
    [null, null],
  ]);
  assert.deepEqual(M.tableGrid(undefined), []);
});

test("the outline: Title and headings, by block, at most 120 characters", () => {
  const items = M.docOutline([para(0, "Report", "Title"), para(1, "Body"), para(2, "Results", "Heading2"), para(3, "   ", "Heading1"), tbl(4), para(5, "x".repeat(200), "Heading1")]);
  assert.deepEqual(
    items.map((o) => [o.id, o.depth]),
    [
      ["b0", 0],
      ["b2", 1],
      ["b5", 0],
    ],
  );
  assert.equal(items[2].title.length, 120);
});

test("kept places: the capability map's blocks and the engine's read-only paragraphs", () => {
  const locked = new Set(["block:3", "slide:0/shape:2"]);
  assert.equal(M.blockLocked(locked, 3), true);
  assert.equal(M.blockLocked(locked, 2), false);
  assert.equal(M.blockLocked(locked, 2, { t: "p", ro: true }), true);
});

test("splits and new paragraphs: never inside a surrogate pair; plain text after a heading", () => {
  assert.deepEqual(M.splitAt("Hello world", 5), { head: "Hello", tail: " world" });
  assert.deepEqual(M.splitAt("a😀b", 2), { head: "a", tail: "😀b" });
  assert.deepEqual(M.splitAt("ab", 9), { head: "ab", tail: "" });
  assert.equal(M.nextParagraphStyle("Heading2"), undefined);
  assert.equal(M.nextParagraphStyle("Title"), undefined);
  assert.equal(M.nextParagraphStyle("Quote"), "Quote");
  assert.equal(M.nextParagraphStyle(null), undefined);
  assert.equal(M.styleLabel("Heading3"), "Heading 3");
  assert.equal(M.styleLabel("Title"), "Title");
  assert.equal(M.styleLabel(undefined), "Text");
});

test("the view stages typed operations only and keeps RTL text's direction", () => {
  const src = code("DocumentEditor.tsx");
  for (const used of ["paragraphTextOps(", "runFormatOps(", "paragraphStyleOps(", "alignmentOps(", "insertParagraphOps(", "deleteParagraphOps(", "tableCellOps(", "anchorFromText(", "alignBlocks("]) assert.ok(src.includes(used), used);
  assert.match(src, /props\.api\.stage\(/);
  assert.match(src, /dir="auto"/);
  assert.match(src, /class="dlv-paper dlv-doc dlv-office-doc"/);
  assert.match(src, /role="toolbar" aria-label="Document tools"/);
  assert.match(src, /import "\.\/css\/document\.css";/);
  // Never the drawing engine's own edits, never the old tiers.
  assert.doesNotMatch(src, /"docx\.edit"|"docx\.table"|onUpgrade/);
  // Edits read the session's current document, never a signal just written.
  assert.match(src, /const liveDoc = \(\) => props\.api\.session\.view\.inspection\.document;/);
});

test("a new paragraph takes the direction of the one it follows (#18966 P2-6)", () => {
  const ar = [para(0, "التقرير السنوي"), para(1, "نظرة عامة"), para(2, "")];
  const en = [para(0, "Annual report"), para(1, "Overview")];
  assert.equal(M.documentRtl(ar), true);
  assert.equal(M.documentRtl(en), false);
  assert.equal(M.documentRtl([]), false);
  // The engine's own word wins, even over the text.
  assert.equal(M.paragraphBidi({ t: "p", ps: { bidi: true } }, "Latin first", false), true);
  assert.equal(M.paragraphBidi({ t: "p", ps: { bidi: false } }, "عربي", true), false);
  // Else the text's first letter; an empty or letterless paragraph follows the document.
  assert.equal(M.paragraphBidi(null, "مرحبا — hello", false), true);
  assert.equal(M.paragraphBidi(null, "Hello مرحبا", true), false);
  assert.equal(M.paragraphBidi(null, "", true), true);
  assert.equal(M.paragraphBidi(null, "١٢٣ — 45", false), false);
  assert.equal(M.paragraphBidi(undefined, undefined, true), true);
  const src = code("DocumentEditor.tsx");
  assert.equal((src.match(/insertParagraphOps\([^;]*bidiAfter\(/g) ?? []).length, 2, "the split and Add paragraph both pass a direction");
});

test("open drafts are flushed before a save or close; a refused edit keeps its words; IME Enter never splits (#18966)", () => {
  const src = code("DocumentEditor.tsx");
  // P1-2: the box or table cell being typed in is committed, and staged, before Save or close decides.
  assert.match(src, /props\.api\.onFlush\(async \(\) => \{\s*if \(cellNow\) commitCell\(\);\s*await commitEdit\(\);\s*await pendingCommit;/);
  assert.match(src, /onCleanup\(\s*props\.api\.onFlush\(/);
  // M5: a refused edit puts the typed text back in its box.
  assert.match(src, /\.then\(\(ok\) => \{\s*if \(!ok\) keepDraft\(b\.block_index, after\);/);
  // M6 (and #21955 residual 1): the composition check comes first in the paragraph box, before Escape or Enter is read.
  const box = src.slice(src.indexOf("const onEditKey = (e: KeyboardEvent) => {"));
  const guard = box.indexOf("if (e.isComposing || e.keyCode === 229) return;");
  assert.ok(guard >= 0);
  assert.ok(guard < box.indexOf('if (e.key === "Escape") {'), "an IME's Escape never closes the box");
  assert.ok(guard < box.indexOf('if (e.key === "Enter") {'), "an IME's Enter never splits");
  assert.ok(guard < box.indexOf("e.preventDefault()"));
});

test("a paragraph's alignment tool is on for what the engine says, and for none where it is not known", () => {
  const p = (ps) => ({ t: "p", runs: [], ...(ps ? { ps } : {}) });
  assert.equal(M.alignmentShown(p()), "left", "none said is left");
  assert.equal(M.alignmentShown(p({ align: "left" })), "left");
  assert.equal(M.alignmentShown(p({ align: "center" })), "center");
  assert.equal(M.alignmentShown(p({ align: "right" })), "right");
  assert.equal(M.alignmentShown(p({ align: "justify" })), "justify");
  assert.equal(M.alignmentShown(p({ align: "distribute" })), "justify");
  assert.equal(M.alignmentShown(p({ align: "both" })), "justify");
  // Right to left: left is the paragraph's start, drawn at the right, so neither side's tool is pressed.
  assert.equal(M.alignmentShown(p({ bidi: true })), null);
  assert.equal(M.alignmentShown(p({ bidi: true, align: "right" })), null);
  assert.equal(M.alignmentShown(p({ bidi: true, align: "center" })), "center");
  assert.equal(M.alignmentShown(p({ align: "start" })), null, "a word the tools do not set presses none");
  assert.equal(M.alignmentShown(null), null, "no engine block, no tool on");
  const src = code("DocumentEditor.tsx");
  assert.match(src, /pressed=\{toolAlign\(\) === a\.id\}/, "each alignment tool says whether it is on");
});

test("the tool row keeps the height its lines take: never squeezed to one line, its second drawn over the page", () => {
  // The scroller is a column of fixed height; a floor alone (`min-height`) let the row shrink back to it once the page
  // overflowed, so a phone's second line of tools stood over the paper.
  const css = readFileSync(resolve(OFFICE, "css/document.css"), "utf8");
  assert.match(css, /\.dlv-office-docwrap\{[^}]*display:flex;flex-direction:column;height:100%/);
  assert.match(css, /\.dlv-office-tools\{[^}]*display:flex;flex:none;flex-wrap:wrap;/);
});

// ---- `#48240` m-a and Step 4b P1-A, driven: a box closed while its pause-save is still applying waits for it, reads
// the view that save left, writes its words once, and keeps the draft flag up until its own stage has landed.

const R = await import("./office-commit-race.mjs");

/** The document's paragraphs and one table's cells, and the engine's four ops on them (`locked`: text edits refused). */
function docSession(blocks = ["Hello"]) {
  const doc = { blocks: [...blocks], cells: { "0:0": "Q1" }, locked: false };
  const s = R.deferredSession((op) => {
    if (op.op === "docx_delete_paragraph") {
      if (doc.blocks[op.block_index] !== op.expect_text) return false;
      doc.blocks.splice(op.block_index, 1);
      return true;
    }
    if (op.op === "docx_replace_text_range") {
      if (doc.locked) return false;
      const cps = [...doc.blocks[op.block_index]];
      if (cps.slice(op.start, op.end).join("") !== op.expect_text) return false;
      cps.splice(op.start, op.end - op.start, ...op.new_text);
      doc.blocks[op.block_index] = cps.join("");
      return true;
    }
    if (op.op === "docx_insert_paragraph_after") {
      doc.blocks.splice(op.block_index + 1, 0, op.text);
      return true;
    }
    if (op.op === "docx_set_table_cell_text") {
      const k = `${op.row}:${op.col}`;
      if (doc.cells[k] !== op.expect_text) return false;
      doc.cells[k] = op.new_text;
      return true;
    }
    throw new Error(`no such op here: ${op.op}`);
  });
  s.doc = doc;
  return s;
}

/** `DocumentEditor`'s paragraph and table-cell boxes, their pause-saves and commits, as its source has them. */
function docBoxes(s) {
  const flags = [];
  let pendingCommit = Promise.resolve();
  let editNow = null;
  let draftNow = "";
  let cellNow = null;
  let cellDraftNow = "";
  let refusedDraft = null;
  const blockAt = (i) => (i < s.doc.blocks.length ? { block_index: i, text: s.doc.blocks[i] } : null);
  const cellText = (c) => s.doc.cells[`${c.row}:${c.col}`] ?? null;
  const commits = R.S.commitChain(() => syncDraft());
  function syncDraft() {
    const e = editNow;
    const c = cellNow;
    const para = !!e && draftNow !== (blockAt(e.block)?.text ?? draftNow);
    const before = c ? cellText(c) : null;
    flags.push(commits.active() || para || (!!c && before !== null && before !== cellDraftNow));
  }
  const { out, dispose } = R.rooted(() => ({
    boxStage: R.S.idleStage({
      busy: () => false,
      stage: () => {
        const e = editNow;
        const b = e ? blockAt(e.block) : null;
        if (!e || !b) return null;
        const words = draftNow;
        if (!R.O.paragraphTextOps(b.block_index, b.text, words).length) return null;
        pendingCommit = commits.after(pendingCommit, () => {
          const now = blockAt(e.block);
          const ops = now ? R.O.paragraphTextOps(now.block_index, now.text, words) : [];
          if (ops.length) return s.stage("Edit text", ops);
        });
        syncDraft();
        return pendingCommit;
      },
    }),
    cellStage: R.S.idleStage({
      busy: () => false,
      stage: () => {
        const e = cellNow;
        if (!e) return null;
        const words = cellDraftNow;
        const opsNow = () => (cellText(e) === null ? [] : R.O.tableCellOps(0, e.row, e.col, cellText(e), words));
        if (!opsNow().length) return null;
        pendingCommit = commits.after(pendingCommit, () => {
          const ops = opsNow();
          if (ops.length) return s.stage("Edit cell", ops);
        });
        syncDraft();
        return pendingCommit;
      },
    }),
  }));
  const { boxStage, cellStage } = out;
  return {
    flag: () => flags.at(-1),
    dispose,
    type(block, text) {
      editNow = { block };
      draftNow = text;
      syncDraft();
      boxStage.poke();
    },
    typeCell(row, col, text) {
      cellNow = { block: 0, row, col };
      cellDraftNow = text;
      syncDraft();
      cellStage.poke();
    },
    pause: async () => (boxStage.now(), cellStage.now(), await R.settle()),
    commitEdit(split) {
      const e = editNow;
      if (!e) return pendingCommit;
      boxStage.cancel();
      const after = draftNow;
      editNow = null;
      pendingCommit = commits.after(pendingCommit, () => {
        const b = blockAt(e.block);
        if (!b) return;
        if (split) {
          const { head, tail } = M.splitAt(after, split.caret);
          return s.stage("New paragraph", [...R.O.paragraphTextOps(b.block_index, b.text, head), ...R.O.insertParagraphOps(b.block_index, tail)]);
        }
        const ops = R.O.paragraphTextOps(b.block_index, b.text, after);
        if (ops.length)
          return s.stage("Edit text", ops).then((ok) => {
            // `keepDraft`: a refused edit's words back in their box.
            if (!ok && !editNow && !cellNow) {
              refusedDraft = { block: b.block_index, text: after };
              editNow = { block: b.block_index };
              draftNow = after;
            }
          });
      });
      syncDraft();
      return pendingCommit;
    },
    /** Escape in the paragraph box (`onEditKey`): a refused draft unchanged goes; any other is committed. */
    escape() {
      const at = editNow;
      const refused = refusedDraft;
      refusedDraft = null;
      if (refused && refused.block === at.block && refused.text === draftNow) {
        editNow = null;
        draftNow = "";
        syncDraft();
      } else void this.commitEdit();
    },
    /** Backspace in an empty paragraph box (`onEditKey`, `#52765` m4): the paragraph deleted behind its pause-save. */
    backspaceEmpty() {
      const at = editNow;
      boxStage.cancel();
      editNow = null;
      draftNow = "";
      pendingCommit = commits.after(pendingCommit, () => {
        const b = blockAt(at.block);
        if (b) return s.stage("Delete paragraph", R.O.deleteParagraphOps(b.block_index, b.text));
      });
      syncDraft();
      return pendingCommit;
    },
    boxOpen: () => editNow !== null,
    commitCell() {
      const e = cellNow;
      if (!e) return;
      cellStage.cancel();
      const after = cellDraftNow;
      cellNow = null;
      pendingCommit = commits.after(pendingCommit, () => {
        const before = cellText(e);
        if (before === null) return;
        const ops = R.O.tableCellOps(0, e.row, e.col, before, after);
        if (ops.length) return s.stage("Edit cell", ops);
      });
      syncDraft();
    },
  };
}

for (const enter of [false, true]) {
  test(`P1-A + m-a: a paragraph's ${enter ? "Enter (split)" : "commit"} while its pause-save applies waits, writes once, and stays a draft until it lands`, async () => {
    const s = docSession();
    const ed = docBoxes(s);
    ed.type(0, "Hello wor");
    assert.equal(ed.flag(), true, "typed, not staged: a draft");
    await ed.pause();
    assert.deepEqual(s.staged.map((x) => x.label), ["Edit text"], "the pause's own save, still applying");
    // More keys, then the box closes (a blur, or Enter) while that save is still being applied.
    ed.type(0, "Hello world");
    const done = enter ? ed.commitEdit({ caret: 11 }) : ed.commitEdit();
    await R.settle();
    assert.equal(s.staged.length, 1, "the commit waits for the save before it reads the paragraph");
    assert.equal(ed.flag(), true, "box closed, words not staged: still a draft (leaving the page asks)");
    await s.land();
    assert.equal(s.doc.blocks[0], "Hello wor");
    assert.equal(s.staged.length, 2, "then the commit stages");
    // Made against the view the pause left: only the words typed after it.
    assert.deepEqual(s.staged[1].ops[0], { op: "docx_replace_text_range", block_index: 0, start: 9, end: 9, expect_text: "", new_text: "ld" });
    assert.equal(ed.flag(), true, "its own stage still applying: still a draft");
    await s.land();
    await done;
    assert.equal(ed.flag(), false, "landed: no draft");
    assert.equal(s.refused, 0, "nothing refused");
    assert.deepEqual(s.doc.blocks, enter ? ["Hello world", ""] : ["Hello world"]);
    assert.equal(s.doc.blocks.join("\n").split("world").length - 1, 1, "written exactly once");
    ed.dispose();
  });
}

test("P1-A + m-a: a table cell's commit while its pause-save applies waits, reads the cell after it, stays a draft until it lands", async () => {
  const s = docSession();
  const ed = docBoxes(s);
  ed.typeCell(0, 0, "Q1 rev");
  await ed.pause();
  ed.typeCell(0, 0, "Q1 revenue");
  ed.commitCell();
  await R.settle();
  assert.equal(s.staged.length, 1);
  assert.equal(ed.flag(), true);
  await s.land();
  assert.deepEqual(s.staged[1].ops[0], { op: "docx_set_table_cell_text", block_index: 0, row: 0, col: 0, expect_text: "Q1 rev", new_text: "Q1 revenue" }, "its `expect_text` is the cell as the pause left it");
  assert.equal(ed.flag(), true);
  await s.land();
  assert.equal(ed.flag(), false);
  assert.equal(s.refused, 0);
  assert.equal(s.doc.cells["0:0"], "Q1 revenue");
  ed.dispose();
});

test("commitChain: counted from the call until its stage settles, refused or thrown included; its run waits for what came before", async () => {
  let syncs = 0;
  const c = R.S.commitChain(() => syncs++);
  let release;
  const before = new Promise((r) => (release = r));
  const order = [];
  const a = c.after(before, () => order.push("a"));
  // Refused: its rejection is the caller's (handled here at once), and it still stops counting once settled.
  let refused = null;
  const b = c.after(Promise.reject(new Error("an earlier stage threw")), () => Promise.reject(new Error("refused"))).catch((e) => void (refused = e.message));
  assert.equal(c.active(), true);
  await R.settle();
  assert.deepEqual(order, [], "never ahead of what it was chained behind");
  await b;
  assert.equal(refused, "refused", "the refusal reaches the caller, never swallowed");
  assert.equal(c.active(), true, "one still waiting");
  release();
  await a;
  assert.deepEqual(order, ["a"]);
  assert.equal(c.active(), false);
  assert.equal(syncs, 2, "the view told again as each settles");
});

test("m-a: the editor counts a closed box's commit until it lands, in both commits, and says so in its draft flag", () => {
  const src = code("DocumentEditor.tsx");
  assert.match(src, /const commits = commitChain\(\(\) => syncDraft\(\)\);/);
  assert.match(src, /props\.api\.draft\?\.\(commits\.active\(\) \|\| para \|\|/);
  assert.match(src, /edit\(null\);\s*pendingCommit = commits\.after\(pendingCommit, \(\) => \{\s*const b = blockAt\(e\.block\);/);
  assert.match(src, /\}\);\s*syncDraft\(\);\s*return pendingCommit;\s*\}/, "told after the commit is counted");
  assert.match(src, /editCell\(null\);\s*pendingCommit = commits\.after\(pendingCommit, \(\) => \{\s*const before = editableCellText/);
  assert.doesNotMatch(src, /edit(Cell)?\(null\);\s*syncDraft\(\);\s*pendingCommit/, "never told no draft before the commit is counted");
  assert.doesNotMatch(src, /pendingCommit = pendingCommit\s*\.catch/);
});

// ---- `#50404`: a session update that keeps the view never draws the document again nor reads its styles, lists or
// pictures again (effects never compare: `engineering/solid-2-ui-hazards` §1); Undo, Redo and the dirty mark still do.

test("#50404: the draw, styles and pictures are keyed on memos of the view; the history still reads every update", () => {
  const src = code("DocumentEditor.tsx");
  assert.match(src, /const viewNow = createMemo\(\(\) => props\.api\.view\(\)\);/);
  assert.match(src, /const viewBytes = createMemo\(\(\) => \(props\.compact \? null : viewNow\(\)\.bytes\)\);/);
  assert.match(src, /createEffect\(viewNow, \(view\) => void draw\(view\.bytes\)\);/);
  assert.match(src, /createEffect\(\s*viewBytes,\s*\(bytes\) => \{\s*if \(!bytes\) return;\s*const t = \+\+factsTurn;/);
  assert.match(src, /createEffect\(\s*viewBytes,\s*\(bytes\) => \{\s*if \(!bytes\) return;\s*const t = \+\+picturesTurn;/);
  assert.doesNotMatch(src, /createEffect\(\s*\(\) => (\(props\.compact \? null : )?props\.api\.view\(\)/);
  assert.match(src, /const history = createMemo\(\(\) => \{\s*props\.api\.view\(\);\s*props\.api\.busy\(\);/, "Undo, Redo and dirty follow every update");
});

test("#50404: driven, an unchanged-view update runs none of the three and still updates the history; a new view runs them", () => {
  const { createEffect, createMemo, createRoot, flush } = R.solid;
  const v1 = { bytes: new Uint8Array([1]) };
  const api = R.viewSession(v1);
  const runs = { draw: 0, facts: 0, pictures: 0, unmemoized: 0 };
  const history = [];
  let dispose;
  createRoot((d) => {
    dispose = d;
    // As `DocumentEditor` has them.
    const viewNow = createMemo(() => api.view());
    const viewBytes = createMemo(() => viewNow().bytes);
    createEffect(viewNow, () => void runs.draw++);
    createEffect(viewBytes, (bytes) => void (bytes && runs.facts++));
    createEffect(viewBytes, (bytes) => void (bytes && runs.pictures++));
    const hist = createMemo(() => {
      api.view();
      return { undo: api.live.state.staged, dirty: api.live.dirty };
    });
    createEffect(hist, (h) => void history.push(h));
    // The hazard the memos remove: an effect keyed straight on `view()` runs again for an update that kept it.
    createEffect(
      () => api.view(),
      () => void runs.unmemoized++,
    );
  });
  flush();
  assert.deepEqual(runs, { draw: 1, facts: 1, pictures: 1, unmemoized: 1 });
  api.saved();
  assert.deepEqual(runs, { draw: 1, facts: 1, pictures: 1, unmemoized: 2 }, "a save landing by itself: nothing drawn or read again");
  assert.deepEqual(history.at(-1), { undo: 1, dirty: false }, "the history still follows it");
  api.changed({ bytes: new Uint8Array([2]) });
  assert.deepEqual(runs, { draw: 2, facts: 2, pictures: 2, unmemoized: 3 }, "a new view: drawn and read again");
  assert.deepEqual(history.at(-1), { undo: 2, dirty: true });
  dispose();
});

// ---- `#52765` m4: the paragraph box's other two ways out. Backspace in an empty box deletes its paragraph behind the
// box's own pause-save (read as that save left it, a draft until it lands); Escape on a refused draft tells the view.

test("m4: driven, Backspace in an emptied box while its pause-save applies waits, deletes the paragraph as left, then no draft", async () => {
  const s = docSession(["Hello", "x"]);
  const ed = docBoxes(s);
  ed.type(1, "");
  await ed.pause();
  assert.deepEqual(s.staged.map((x) => x.label), ["Edit text"], "the pause's own save of the emptied paragraph, still applying");
  const done = ed.backspaceEmpty();
  await R.settle();
  assert.equal(s.staged.length, 1, "the delete waits for the save before it reads the paragraph");
  assert.equal(ed.flag(), true, "box closed, delete not staged: still a draft (leaving the page asks)");
  await s.land();
  assert.equal(s.doc.blocks[1], "");
  assert.deepEqual(s.staged[1], { label: "Delete paragraph", ops: [{ op: "docx_delete_paragraph", block_index: 1, expect_text: "" }] }, "its `expect_text` is the paragraph as the pause left it, never \"x\"");
  assert.equal(ed.flag(), true, "its own stage still applying: still a draft");
  await s.land();
  await done;
  assert.equal(ed.flag(), false, "landed: no draft");
  assert.equal(s.refused, 0, "nothing refused");
  assert.deepEqual(s.doc.blocks, ["Hello"]);
  ed.dispose();
});

test("m4: driven, an armed pause never fires after Backspace closed the box", async () => {
  const s = docSession(["Hello", ""]);
  const ed = docBoxes(s);
  ed.type(1, "");
  const done = ed.backspaceEmpty();
  await R.settle();
  assert.deepEqual(s.staged.map((x) => x.label), ["Delete paragraph"]);
  await s.land();
  await done;
  await ed.pause();
  assert.equal(s.staged.length, 1, "no pause-save after the delete");
  assert.deepEqual(s.doc.blocks, ["Hello"]);
  assert.equal(ed.flag(), false);
  ed.dispose();
});

test("m4: driven, Escape on a refused draft closes the box and clears the draft flag", async () => {
  const s = docSession(["Hello"]);
  s.doc.locked = true;
  const ed = docBoxes(s);
  ed.type(0, "Hello there");
  const done = ed.commitEdit();
  await R.settle();
  await s.land();
  await done;
  assert.equal(s.refused, 1);
  assert.equal(ed.boxOpen(), true, "the refused words are back in their box");
  assert.equal(ed.flag(), true, "and they are a draft");
  ed.escape();
  assert.equal(ed.boxOpen(), false, "Escape on them unchanged lets them go");
  assert.equal(ed.flag(), false, "the view is told: no draft lingers");
  assert.equal(s.staged.length, 1, "nothing staged again");
  ed.dispose();
});

test("m4: the editor's Backspace delete is chained behind the pause-save, and Escape on a refused draft says so", () => {
  const src = code("DocumentEditor.tsx");
  assert.match(
    src,
    /if \(e\.key === "Backspace" && ta\.value === "" && ta\.selectionStart === 0\) \{\s*e\.preventDefault\(\);\s*boxStage\.cancel\(\);\s*const entered = props\.api\.asked\?\.\(\);\s*edit\(null\);\s*pendingCommit = commits\.after\(pendingCommit, \(\) => \{\s*const b = blockAt\(at\.block\);\s*if \(b\) return props\.api\.stage\("Delete paragraph", deleteParagraphOps\(b\.block_index, b\.text\), entered\);\s*props\.api\.refused\?\.\(entered\);\s*\}\);\s*syncDraft\(\);\s*\}/,
  );
  assert.doesNotMatch(src, /if \(b\) pendingCommit = props\.api\.stage\("Delete paragraph"/, "never read before the pause-save lands");
  assert.match(src, /if \(refused && refused\.block === at\.block && refused\.text === draftNow\) \{\s*edit\(null\);\s*syncDraft\(\);\s*\} else void commitEdit\(\);/);
});
