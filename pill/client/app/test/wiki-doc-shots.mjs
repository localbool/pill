// Pictures of the Wiki's doc wording, for looking at by eye (the glossary sweep: doc, docs, Docs, New doc, Search docs,
// About this doc, On this doc): the index, a doc, a new doc, a sub-wiki, the Docs sheet, Move and Hive Review, at a
// computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper
// (light). After every picture the screen's own words (the bars, lists, sheets, menus and editor, and every
// aria-label, title and placeholder; a doc's written body, `.wk-md`, aside) are read for "page" / "pages": any found is
// noted in notes.json and the script exits 1. A step that fails is noted and its picture taken as the screen stands.
// CHROME=… node test/wiki-doc-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const out = resolve(process.argv[2] ?? "wiki-doc-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const OPEN = "runbooks/deploy";
const OPEN_TITLE = "Deploy runbook";
const BODY = ["Intro", "Before you start", "Build", "Ship", "Roll back", "After"].map((h, i) => `## ${h}\n\nStep ${i + 1} of the release: what to check, who to tell and where the logs are. See [[runbooks/rollback]] and [[missing-doc]].`).join("\n\n");
const DOCS = [
  ["runbooks/rollback", "Rollback runbook"],
  ["runbooks/recovery/restore", "Restore a backup"],
  ["engineering/architecture", "Architecture"],
  ["marketing/brand/voice", "Brand voice"],
  ["support/escalations", "Escalations"],
];

function seed(hub, project) {
  for (const [slug, title] of DOCS) {
    const w = hubCmd(hub, "wiki.write", { project, slug, title, summary: `${title}, for the pictures`, body: `# ${title}\n\nWhat ${title.toLowerCase()} covers.`, expected_version: 0, change_summary: "New doc" });
    if (!w.ok) notes.push(`seed ${slug}: ${J(w)}`);
  }
  const w = hubCmd(hub, "wiki.write", { project, slug: OPEN, title: OPEN_TITLE, summary: "How a release goes out, step by step", body: BODY, expected_version: 0, change_summary: "New doc" });
  if (!w.ok) notes.push(`seed ${OPEN}: ${J(w)}`);
}

/**
 * The screen's own words, as the page has them: the text of the Wiki's chrome, sheets and menus (a doc's written body,
 * `.wk-md`, left out: it is the seed's, not the app's) and every aria-label, title and placeholder on show, one a line.
 */
const CHROME_WORDS = `(() => {
  const roots = [...document.querySelectorAll('.wk, .u-sheet, .u-menu, [role=dialog]')];
  const said = [];
  const seen = new Set();
  for (const root of roots) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const el = t.parentElement;
      if (!el || seen.has(t) || el.closest('.wk-md, script, style')) continue;
      seen.add(t);
      said.push(t.textContent);
    }
    for (const el of [root, ...root.querySelectorAll('[aria-label], [title], [placeholder], [aria-description]')]) {
      if (el.closest('.wk-md')) continue;
      for (const a of ['aria-label', 'title', 'placeholder', 'aria-description']) if (el.hasAttribute(a)) said.push(el.getAttribute(a));
    }
  }
  return said.join('\\n');
})()`;

/** "page" / "pages" as a word in what the screen says, each with a little after it. */
const PAGE_WORDS = /\b[Pp]ages?\b[^\n]{0,30}/g;

const MENU_PICK = (label) =>
  `(() => { const m = [...document.querySelectorAll('.u-menu .u-menu-i')].find(m => (m.querySelector('.u-menu-l')?.firstChild?.textContent ?? m.textContent).trim() === ${J(label)}); if (!m) return false; m.click(); return true; })()`;

/** The focused element as it is drawn: which, whether it shows as keyboard-focused, and its outline. */
const FOCUS = `(() => { const e = document.activeElement; if (!e || e === document.body) return null; const s = getComputedStyle(e); return { el: e.tagName.toLowerCase() + '.' + [...e.classList].join('.'), name: e.getAttribute('aria-label') ?? '', visible: e.matches(':focus-visible'), outline: s.outlineStyle + ' ' + s.outlineWidth, offset: s.outlineOffset }; })()`;

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const project = app.world.projects[0];
  seed(app.hub, project);
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 240)}`);
    }
  };
  const key = async (key, code, keyCode) => {
    for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode });
  };
  const shot = async (name, mode) => {
    await wait(500);
    const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
    await app.shot(join(out, file));
    const words = String(await app.run(CHROME_WORDS));
    const focus = await app.run(FOCUS);
    screens.push({ file, chars: words.length, page_words: words.match(PAGE_WORDS) ?? [], focus });
  };
  const escape = async () => {
    await key("Escape", "Escape", 27);
    await wait(400);
  };
  const go = async (screen, ready) => {
    await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
    await app.until(ready, 20_000);
    await wait(600);
  };
  const openMore = async (pick) => {
    await app.until(`!!document.querySelector('.wk .wk-bar .wk-more')`, 10_000);
    await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
    await app.until(`document.querySelectorAll('.u-menu .u-menu-i').length > 0`, 10_000);
    await wait(300);
    if (!(await app.run(MENU_PICK(pick)))) throw new Error(`no "${pick}" under More`);
  };
  /** Types into the list's search as a person would: the field focused and emptied, then the words put in. */
  const search = async (words) => {
    await app.run(`(() => { const i = document.querySelector('.wk .wk-search input'); i.focus(); i.select(); return true; })()`);
    await key("Backspace", "Backspace", 8);
    await app.send("Input.insertText", { text: words });
    await wait(600);
  };
  const DOC_READY = `document.getElementById('wk-dt')?.textContent === ${J(OPEN_TITLE)}`;
  const FOLDER_READY = `!!document.querySelector('.wk .wk-ov') && !!document.getElementById('wk-ovp')`;
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });

      if (d.name !== "tablet") {
        await tryStep(`${mode} index`, async () => {
          await go({ kind: "wiki" }, `!!document.querySelector('.wk .wk-bar') && document.querySelectorAll('.wk .wk-row, .wk .wk-nil').length > 0`);
          await shot("index", mode);
        });
      }
      if (d.name === "phone") {
        await tryStep(`${mode} index search`, async () => {
          await go({ kind: "wiki" }, `!!document.querySelector('.wk .wk-search input')`);
          await search("runbook");
          await app.until(`/\\b(docs?|sub-wikis?)\\b/.test(document.querySelector('.wk .wk-st')?.textContent ?? '')`, 10_000);
          notes.push(`${d.name} ${mode} search "runbook": ${await app.run(`document.querySelector('.wk .wk-st')?.textContent`)}`);
          await shot("index-search", mode);
          await search("zzz");
          await app.until(`document.querySelector('.wk .wk-st')?.textContent === 'No docs match.'`, 10_000);
          await shot("index-search-empty", mode);
          await search("");
          await app.run(`document.activeElement?.blur()`);
        });
      }

      await tryStep(`${mode} doc`, async () => {
        await go({ kind: "wiki", slug: OPEN }, DOC_READY);
        await shot("doc", mode);
      });
      if (d.name === "desktop") {
        await tryStep(`${mode} on this doc menu`, async () => {
          await app.until(`!!document.querySelector('.wk .wk-bar .wk-toc-m')`, 10_000);
          await app.run(`document.querySelector('.wk .wk-bar .wk-toc-m').click()`);
          await app.until(`document.querySelectorAll('.u-menu .u-menu-i').length > 0`, 10_000);
          await shot("doc-on-this-doc", mode);
          await escape();
        });
        await tryStep(`${mode} new doc`, async () => {
          await go({ kind: "wiki", slug: OPEN }, DOC_READY);
          await app.run(`document.querySelector('.wk .wk-bar .wk-new').click()`);
          await app.until(`document.querySelector('.wk .wk-ed h2')?.textContent === 'New doc' && !!document.querySelector('.wk .wk-tb[data-insert=link]')`, 10_000);
          await shot("new-doc", mode);
          await app.run(`[...document.querySelectorAll('.wk button')].find(b => b.textContent.trim() === 'Cancel')?.click()`);
          await app.until(`!document.querySelector('.wk .wk-ed')`, 10_000);
        });
        await tryStep(`${mode} missing doc`, async () => {
          await go({ kind: "wiki", slug: "no-such-doc" }, `[...document.querySelectorAll('.wk p')].some(p => p.textContent === 'No doc at this address')`);
          await shot("missing-doc", mode);
        });
      }
      if (d.name === "phone") {
        await tryStep(`${mode} about this doc`, async () => {
          await go({ kind: "wiki", slug: OPEN }, DOC_READY);
          await app.run(`document.querySelector('.wk .wk-about')?.scrollIntoView({ block: "center" })`);
          await app.until(`document.querySelector('.wk .wk-about h3')?.textContent === 'About this doc'`, 10_000);
          await shot("doc-about", mode);
        });
      }
      await tryStep(`${mode} move doc`, async () => {
        await go({ kind: "wiki", slug: OPEN }, DOC_READY);
        await openMore("Move to");
        await app.until(`!!document.querySelector('.wkm input[name=name]')`, 10_000);
        await shot("move-doc", mode);
        await escape();
      });
      await tryStep(`${mode} folder`, async () => {
        await go({ kind: "wiki", folder: "runbooks" }, FOLDER_READY);
        if (d.name === "phone") {
          // Back, focused from the keyboard: its ring drawn inside the 44px button, clear of the screen's edges and the name.
          await key("Tab", "Tab", 9);
          await app.run(`document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a')?.focus()`);
          await app.until(`document.activeElement === document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a')`, 5_000);
        }
        await shot("folder", mode);
        await app.run(`document.getElementById('wk-ovp')?.scrollIntoView({ block: "center" })`);
        await shot("folder-docs", mode);
        await app.run(`document.activeElement?.blur()`);
      });
      if (d.name !== "phone") {
        // The phone's sub-wiki bar holds Back, its name and New doc only (Wiki.tsx); Move folder is on the wider screens.
        await tryStep(`${mode} move folder`, async () => {
          await go({ kind: "wiki", folder: "runbooks" }, `!!document.querySelector('.wk .wk-ov')`);
          await openMore("Move folder");
          await app.until(`!!document.querySelector('.wkm input[name=name]')`, 10_000);
          await shot("move-folder", mode);
          await escape();
        });
      }
      if (d.name === "tablet") {
        await tryStep(`${mode} docs sheet`, async () => {
          await go({ kind: "wiki", slug: OPEN }, `!!document.querySelector('.wk .wk-bar .wk-pages')`);
          await app.run(`document.querySelector('.wk .wk-bar .wk-pages').click()`);
          await app.until(`!!document.querySelector('.u-sheet.wk-pagesheet .wk-nav')`, 10_000);
          // The sheet puts the focus in its search: the field's ring drawn whole, inside the sheet's top.
          await app.until(`document.activeElement === document.querySelector('.u-sheet.wk-pagesheet .wk-search input')`, 5_000);
          await shot("docs-sheet", mode);
          await escape();
        });
      }
      if (d.name === "desktop") {
        await tryStep(`${mode} hive review`, async () => {
          await go({ kind: "wiki" }, `!!document.querySelector('.wk .wk-bar .wk-hive')`);
          await app.run(`document.querySelector('.wk .wk-bar .wk-hive').click()`);
          await app.until(`!!document.querySelector('.wkr .wkr-does')`, 10_000);
          await shot("hive-review", mode);
          await escape();
        });
      }
    }
  } finally {
    await app.close();
  }
}

const hits = screens.filter((s) => s.page_words.length);
writeFileSync(join(out, "notes.json"), J({ taken: screens.length, screens_with_page_words: hits.map((s) => s.file), screens, notes }, null, 2));
console.log(`taken ${screens.length} pictures in ${out}; chrome page words on ${hits.length} screen(s)`);
for (const s of screens) console.log(`screen ${s.file}: ${s.chars} chars of chrome, page words ${s.page_words.length ? J(s.page_words) : "none"}${s.focus ? `, focus ${J(s.focus)}` : ""}`);
for (const n of notes) console.log(`note: ${n}`);
if (hits.length) process.exitCode = 1;
