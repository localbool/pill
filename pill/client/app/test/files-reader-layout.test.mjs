// The Files reader as a person sees it (spec 7.6; `files/Files.tsx`, `design/files-explorer.css`): beside the list on a
// wide pane and in its place on a narrow one, decided by the pane through the `fx` size container (ruling 4), and the
// file itself on screen in the Deliverable Surface (`DeliverableView`, DL-2C), its words drawn in the surface's body.
//
// The shell names the same element's container for the other screens (`sidebar-ux.css`, `pane mn main`); Files keeps
// its own name beside them, or every `@container fx` rule falls silent: the reader drops under the list and its body
// is drawn 0px tall, the file never seen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { upFrom } from "./crumbs-up.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

/** Where the reader's parts are, and whether the file's words are inside the window. */
const LAYOUT = `(() => {
  const q = (s) => document.querySelector(s);
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
  const root = q('.main.fx');
  const body = q('.main.fx .dlv-body');
  // The code view may draw the words in a shadow root of its own (Pierre's \`diffs-container\`).
  const text = (e) => (e ? e.textContent + [...e.querySelectorAll('diffs-container')].map((c) => c.shadowRoot?.textContent ?? '').join('') : '');
  // The first element in the body that holds the words, for whether it is on screen.
  const words = body ? [...body.querySelectorAll('pre, diffs-container, .dla-code')].find((e) => text(e).includes('line 000000')) ?? null : null;
  // On screen: what is drawn at a point inside it is it (or inside it), never something over it or a box clipped to 0px.
  const seen = (e) => {
    const r = e?.getBoundingClientRect();
    if (!r || r.height < 1 || r.width < 1) return false;
    const x = Math.min(Math.max(r.left + 8, 0), innerWidth - 1), y = Math.min(Math.max(r.top + Math.min(8, r.height / 2), 0), innerHeight - 1);
    const at = document.elementFromPoint(x, y);
    return !!at && (e === at || e.contains(at) || (at.getRootNode() instanceof ShadowRoot && e.contains(at.getRootNode().host)));
  };
  // Each box from the pane down to the reader's body, for a failure to say where the height was lost.
  const chain = ['.main.fx', '.fx-page', '.fx-read', '.main.fx .dlv', '.main.fx .dlv-body'].map((s) => { const e = q(s); if (!e) return s + ': none'; const c = getComputedStyle(e); return s + ': ' + Math.round(e.getBoundingClientRect().height) + 'px ' + c.display + ' h=' + c.height + ' flex=' + c.flex + ' rows=' + c.gridTemplateRows; });
  return {
    names: root ? getComputedStyle(root).containerName.split(/\\s+/) : [],
    list: box(q('.fx-list')),
    read: box(q('.fx-read')),
    body: box(body),
    words: !!words,
    wordsSeen: seen(words),
    chain,
  };
})()`;

test("the reader sits beside the list on a wide pane and in its place on a narrow one, the file on screen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-"));
  const path = join(dir, "build.log");
  // Some 4,000 lines of words: taller than any window, so the body must scroll, not grow.
  writeFileSync(path, Array.from({ length: 4_000 }, (_, i) => `line ${String(i).padStart(6, "0")}  INFO  a step of the build\n`).join(""));
  try {
    for (const [name, width, height, finger] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
      const app = await openApp({ width, height, hover: !finger, signal: t.signal });
      try {
        if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        const node = rows(app.hub, "node").find((n) => !n.revoked) ?? rows(app.hub, "node")[0];
        await app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${JSON.stringify(node.id)}, path: ${JSON.stringify(path)} } })`);
        await app.until(`(${LAYOUT}).words`, 45_000);
        const at = await app.run(LAYOUT);
        const say = `${name}: ${JSON.stringify(at)}`;
        assert.ok(at.names.includes("fx"), `Files keeps its own container name beside the shell's: ${say}`);
        assert.ok(at.body.h > 100, `the reader's body is drawn, not 0px tall: ${say}`);
        assert.ok(at.words && at.wordsSeen, `the file's words are on screen: ${say}`);
        if (name === "desktop") {
          // 1440 wide: the pane is past 680px, so the reader is beside the list, from the top of the body down.
          assert.ok(at.list && at.read && at.read.left >= at.list.right - 1, `beside the list: ${say}`);
          assert.ok(Math.abs(at.read.top - at.list.top) <= 1, `side by side, not under it: ${say}`);
        } else if (name === "tablet") {
          // 834 wide, the sidebar open: the pane is under 680px, so the reader takes the list's place.
          assert.ok(!at.list || at.list.h === 0, `the list gives way to the reader: ${say}`);
          assert.ok(at.read, say);
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A file opened from the keyboard where the list gives way to the reader (#16639 N1): the row it was opened from is no
// longer drawn, so the focus would fall to the page, out of Files' reach (Escape never closes the file) and telling a
// screen reader nothing. It goes into the reader (its title), and Escape gives the list back with the focus on the row.
/** Presses a key as a keyboard does: Enter types its character, so a button acts on it. */
async function press(app, key) {
  const codes = { Escape: 27, Enter: 13 };
  const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
  await app.send("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", text: "\r", unmodifiedText: "\r", ...base } : { type: "rawKeyDown", ...base });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** Where the focus is, the row named `file` (its last part) among the places it can be. */
const focusAt = (file = "notes.log") => `(() => {
  const a = document.activeElement;
  const list = document.querySelector('.fx-list');
  return {
    tag: a ? a.tagName + '.' + [...a.classList].join('.') : null,
    inFiles: !!a && a !== document.body && !!a.closest('.main.fx'),
    title: !!a && a.matches('.dlv-title'),
    drawn: !!a && a.getClientRects().length > 0,
    outline: a ? getComputedStyle(a).outlineStyle : null,
    row: !!a && a.matches('.fx-n') && !!a.closest('[data-path$=${JSON.stringify("/" + file)}]'),
    list: !!list && list.getClientRects().length > 0,
    reader: !!document.querySelector('.main.fx .dlv'),
  };
})()`;
const FOCUS = focusAt();
const rowOf = (file) => `document.querySelector('.fx-list [data-path$=${JSON.stringify("/" + file)}] .fx-n')`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Files open on `dir` at `width`x`height` (a finger's, but for the desktop), the focus on `file`'s row. */
async function filesAt(t, dir, file, { width, height, finger = true }) {
  const app = await openApp({ width, height, hover: !finger, signal: t.signal });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const node = rows(app.hub, "node").find((n) => !n.revoked) ?? rows(app.hub, "node")[0];
    await app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${JSON.stringify(node.id)}, path: ${JSON.stringify(dir)} } })`);
    const ROW = rowOf(file);
    await app.until(`!!${ROW} && ${ROW}.getClientRects().length > 0`, 45_000);
    await app.run(`${ROW}.focus(), true`);
    assert.ok((await app.run(focusAt(file))).row, `${width}x${height}: the row has the focus`);
    return app;
  } catch (e) {
    await app.close();
    throw e;
  }
}

/** Enter on the focused row: the reader takes the list's place and the focus goes to its title, drawn with no ring. */
async function enterReader(app, name, file = "notes.log") {
  await press(app, "Enter");
  const F = focusAt(file);
  const into = await app.until(`(() => { const f = ${F}; return f.inFiles && f.title && f.drawn && f; })()`, 45_000).catch(async () => app.run(F));
  const said = `${name}: ${JSON.stringify(into)}`;
  assert.ok(into.reader && into.inFiles && into.title && into.drawn, `the focus is in the reader, on its title: ${said}`);
  assert.ok(!into.list, `the list gave way to the reader: ${said}`);
  // #16639 P2-2: `no-focus-outline.css` wins over the title's own ring, as everywhere in the app.
  assert.equal(into.outline, "none", `the title is drawn with no focus ring: ${said}`);
}

/** The list back with the focus on `file`'s row. */
async function backOnRow(app, name, file = "notes.log") {
  const F = focusAt(file);
  const out = await app.until(`(() => { const f = ${F}; return f.list && !f.reader && f; })()`, 15_000).catch(async () => app.run(F));
  assert.ok(out.list && !out.reader, `the file is closed and the list is back: ${name}: ${JSON.stringify(out)}`);
  const back = await app.until(`(() => { const f = ${F}; return f.row && f; })()`, 5_000).catch(async () => app.run(F));
  assert.ok(back.row, `the focus is back on the row the file was opened from: ${name}: ${JSON.stringify(back)}`);
}

const notes = (dir) => writeFileSync(join(dir, "notes.log"), Array.from({ length: 200 }, (_, i) => `line ${String(i).padStart(6, "0")}  a note\n`).join(""));

test("a file opened from the keyboard on a narrow pane or a phone takes the focus into the reader, and Escape gives the list back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-focus-"));
  notes(dir);
  try {
    for (const [name, width, height] of [["tablet", 834, 1194], ["phone", 390, 844]]) {
      const app = await filesAt(t, dir, "notes.log", { width, height });
      try {
        await enterReader(app, name);
        await press(app, "Escape");
        await backOnRow(app, name);
      } finally {
        await app.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #16639 P2-3: a link opens as an address, and one to a file turns into a file once it answers so; the reader still
// takes the focus then, and Escape gives it back to the link's own row.
test("a link to a file opened from the keyboard on a narrow pane takes the focus into the reader too", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-link-"));
  notes(dir);
  symlinkSync("notes.log", join(dir, "link.log"));
  try {
    const app = await filesAt(t, dir, "link.log", { width: 834, height: 1194 });
    try {
      await enterReader(app, "tablet, a link", "link.log");
      await press(app, "Escape");
      await backOnRow(app, "tablet, a link", "link.log");
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The phone's reader: its Back button gives the folder back with the focus on the row (#16639 Minor 4). (Escape in the
// words typed to the file, #16639 P2-1, went with the Steer field: the reader has no field of its own now, #38561.)
test("on a phone, the reader's Back gives the row the focus, and the reader draws no Steer field", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-phone-"));
  notes(dir);
  try {
    const app = await filesAt(t, dir, "notes.log", { width: 390, height: 844 });
    try {
      await enterReader(app, "phone");
      await app.until(`(() => { const b = document.querySelector('.main.fx .dlv-bar nav.u-cr .u-cr-a'); return !!b && b.getClientRects().length > 0; })()`, 15_000);
      assert.equal(await app.run(`!!document.querySelector('.main.fx :is(.dlv-steer-foot, .dlv-steer, .dlv-steer-input)')`), false, "no Steer field");
      await upFrom(app, ".main.fx .dlv-bar");
      await backOnRow(app, "phone, Back");
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Beside the list (a pane of 680px or more) the row is still drawn: it keeps the focus, never pulled into the reader.
test("a file opened from the keyboard on a wide pane leaves the focus on its row", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-wide-"));
  notes(dir);
  try {
    const app = await filesAt(t, dir, "notes.log", { width: 1440, height: 900, finger: false });
    try {
      await press(app, "Enter");
      await app.until(`(() => { const t = document.querySelector('.main.fx .dlv-title'); return !!t && t.getClientRects().length > 0; })()`, 45_000);
      // The reader's wait runs a frame at a time once the file is read: time for it to have tried.
      await pause(1_000);
      const at = await app.run(FOCUS);
      const said = JSON.stringify(at);
      assert.ok(at.reader && at.list, `the reader is beside the list: ${said}`);
      assert.ok(at.row && !at.title, `the row keeps the focus: ${said}`);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A file gone by the time it is opened on a phone (#17508 Minor 2): the reader draws no surface, so no bar and no Back
// of its own. What it says went wrong holds the way back, and the focus goes there (else it waits on the page, out of
// Files' reach); pressing it gives the folder back. Back says where it goes, and a folder's name has no length: in a
// folder named past 45 characters (#17708 Minor 1) it ends in an ellipsis inside the 358px column, never cut by the pane,
// and a screen reader landing on it hears why the file did not open (#17708 Minor 2).
test("on a phone, a file that is gone says so with a Back that has the focus and gives the folder back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "Quarterly board pack and investor appendices, final "));
  notes(dir);
  writeFileSync(join(dir, "gone.log"), "soon gone\n");
  try {
    const app = await filesAt(t, dir, "gone.log", { width: 390, height: 844 });
    try {
      rmSync(join(dir, "gone.log"));
      await press(app, "Enter");
      const AT = `(() => {
        const a = document.activeElement;
        const box = document.querySelector('.main.fx [data-reader-trouble]');
        return { box: !!box, words: box ? box.textContent : null, back: !!a && !!a.closest('.main.fx [data-reader-trouble]') && a.matches('button'), label: a ? a.textContent : null, list: !!document.querySelector('.fx-list') && document.querySelector('.fx-list').getClientRects().length > 0 };
      })()`;
      const on = await app.until(`(() => { const f = ${AT}; return f.back && f; })()`, 45_000).catch(async () => app.run(AT));
      const said = JSON.stringify(on);
      assert.ok(on.box && /File not found/.test(on.words ?? ""), `the reader says the file is gone: ${said}`);
      assert.ok(on.back && /^Back to /.test(on.label ?? ""), `the focus is on its Back: ${said}`);
      assert.ok(!on.list, `the reader has the list's place: ${said}`);
      const fit = await app.run(`(() => {
        const b = document.activeElement, w = b.querySelector('span'), r = b.getBoundingClientRect();
        const ids = (b.getAttribute('aria-describedby') ?? '').split(/\\s+/).filter(Boolean);
        return {
          label: b.textContent, chars: b.textContent.length, title: b.title, left: r.left, right: r.right, h: r.height,
          cut: w.scrollWidth > w.clientWidth + 1, ellipsis: getComputedStyle(w).textOverflow,
          sideways: document.documentElement.scrollWidth > innerWidth || document.querySelector('.main.fx').scrollWidth > document.querySelector('.main.fx').clientWidth,
          described: ids.map((i) => document.getElementById(i)?.textContent ?? null).join(' | '),
        };
      })()`);
      const fits = JSON.stringify(fit);
      assert.ok(fit.chars >= 53, `the folder's name is a long one: ${fits}`);
      assert.ok(fit.left >= 8 && fit.right <= 382, `Back stays inside the column, 8px or more off each edge: ${fits}`);
      assert.ok(fit.cut && fit.ellipsis === "ellipsis", `its words end in an ellipsis, not cut by the pane: ${fits}`);
      assert.equal(fit.title, fit.label, `its tip says the words whole: ${fits}`);
      assert.ok(fit.h >= 44, `a finger's height: ${fits}`);
      assert.ok(!fit.sideways, `nothing scrolls sideways: ${fits}`);
      assert.match(fit.described, /^File not found \| It may have been moved or removed\.$/, `Back is described by why the file did not open: ${fits}`);
      await press(app, "Enter");
      const out = await app.until(`(() => { const f = ${AT}; return f.list && !f.box && f; })()`, 15_000).catch(async () => app.run(AT));
      assert.ok(out.list && !out.box, `Back gives the folder back: ${JSON.stringify(out)}`);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The folder's filter beside the reader on the desktop (#17593 Minor 1): the first Escape empties it and the file
// stays; the next, on nothing typed, closes the file as Escape anywhere else in the list does.
test("on the desktop, Escape in the folder's filter empties it first, then closes the file beside the list", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-reader-filter-"));
  notes(dir);
  // Enough rows for the filter to be drawn (FILTER_FROM).
  for (let i = 0; i < 14; i++) writeFileSync(join(dir, `more-${String(i).padStart(2, "0")}.txt`), "more\n");
  try {
    const app = await filesAt(t, dir, "notes.log", { width: 1440, height: 900, finger: false });
    try {
      await press(app, "Enter");
      await app.until(`(() => { const t = document.querySelector('.main.fx .dlv-title'); return !!t && t.getClientRects().length > 0; })()`, 45_000);
      const FIND = `document.querySelector('.main.fx .fx-find .u-search-in')`;
      await app.until(`!!${FIND} && ${FIND}.getClientRects().length > 0`, 15_000);
      await app.run(`${FIND}.focus(), true`);
      await app.send("Input.insertText", { text: "more" });
      assert.equal(await app.run(`${FIND}.value`), "more", "the words are typed in the filter");

      await press(app, "Escape");
      await pause(800);
      const first = await app.run(`(() => ({ ...${FOCUS}, value: ${FIND}?.value ?? null, inFilter: document.activeElement === ${FIND} }))()`);
      const said = JSON.stringify(first);
      assert.equal(first.value, "", `the first Escape empties the filter: ${said}`);
      assert.ok(first.reader && first.list, `and the file stays open beside the list: ${said}`);
      assert.ok(first.inFilter, `the focus stays in the filter: ${said}`);

      await press(app, "Escape");
      const out = await app.until(`(() => { const f = ${FOCUS}; return f.list && !f.reader && f; })()`, 15_000).catch(async () => app.run(FOCUS));
      assert.ok(out.list && !out.reader, `the next Escape, on nothing typed, closes the file: ${JSON.stringify(out)}`);
      // The list stays where the focus was (#17708 Minor 4): Files never takes it from the filter to a row.
      await pause(800);
      const after = await app.run(`(() => ({ inFilter: document.activeElement === ${FIND}, value: ${FIND}?.value ?? null }))()`);
      assert.ok(after.inFilter && after.value === "", `the focus stays in the empty filter after the file closes: ${JSON.stringify(after)}`);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
