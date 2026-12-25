// Unsaved edits crossing between Expanded and the Side Panel, in a real browser on the demo hub. The app's one shared
// surface (`sharedSurface.tsx`) is moved, never closed, so its leave guard asks nothing and saves nothing first
// (`surfaceStays`), whatever the browser: with `moveBefore` (Chromium, Firefox) the node moves as it is; without it
// (Safari, iPadOS, the Mac app's WKWebView) it is taken out and put back, which reloads frames and drops the focus with
// no `blur`. No editor keeps unsaved edits in a frame, so nothing is lost there either. That is what this holds:
//
//   - each editor that guards its close (a sheet, a document, a CSV, Markdown, a PDF) is edited Expanded, its words left
//     in the open box and its save held on its way to the hub; Back takes it beside its thread and Forward Expanded
//     again, at once: the same mount, the words still there, nothing asked and nothing committed by the move;
//   - let go, the edit is saved, and the file opened afresh has it;
//   - a save that failed, or that the hub refused (the file changed meanwhile), is not asked about by the move either:
//     its words and what is said of it move with the file, and leaving the file still asks;
//   - a PDF's text box and form field, whose words are staged only as they are left, never lose them to a move that
//     took the focus with no `blur`: another edit saved meanwhile does not call the file saved, leaving it saves them,
//     and where they can't be saved it asks; a mark drawn on it, its save failed, is asked about too; the page hidden
//     saves them, and in a conflict the download has them;
//   - an edit no box holds (a checkbox, a choice, a drawn mark) is unsaved from the press: the file left while the engine
//     still stages it waits for it, and saves it;
//   - a form field's own value typed back while the engine still has the one it replaces is what is saved;
//   - a form value the engine refuses is in no save: Done stays and leaving asks while its field keeps it, typed over and
//     back to the same words too, in the page or in the sheet under a finger; Revert, focus or none, leaves nothing to ask.
//
// On a desktop and on an iPad upright, with the browser's own `moveBefore` and with none. Alone: `CHROME=<headless
// Chrome> node --test test/surface-move-unsaved-browser.test.mjs`; `PLAYWRIGHT_DIR=<folder with playwright>
// BROWSER=webkit` runs it in WebKit (playwright-launch.mjs). Skipped where there is no built hub or no browser.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER, launchBrowser } from "./playwright-launch.mjs";
import { demoEnv, ephemeralTmpdir, parseAppPort } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { HUB, cmd, hubRead, registerKept, uploadKept } from "./deliverables-seed.mjs";
import { formPdf } from "./pdf-fixtures.mjs";
import { awayFromFiles } from "./minimal-chrome-probe.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const FULL = "section.dlv[data-placement=fullpage]";
const PANEL = ".dlp section.dlv[data-placement=panel]";
const LIVE = "section.dlv:not([data-placement=inline])";
const skip = !(existsSync(HUB) && (process.env.PLAYWRIGHT_DIR || process.env.CHROME)) && "needs target/release/pill-hub and CHROME, or PLAYWRIGHT_DIR (with BROWSER=webkit for WebKit)";

/** In the page: the hub's commits held on their way ("hold") or refused ("fail") while `__saves.mode` says so. */
const HOLD = `(() => {
  if (window.__saves) return true;
  const s = (window.__saves = { mode: "", held: [], failed: 0 });
  const pill = __pill.the();
  const send = pill.send.bind(pill);
  pill.send = (name, args, opts) => {
    if (name !== "deliverable.commit_revision" || !s.mode) return send(name, args, opts);
    if (s.mode === "fail") return s.failed++, { answer: Promise.resolve({ ok: false, reason: "no room on the hub" }) };
    return { answer: new Promise((done) => s.held.push(() => done(send(name, args, opts).answer))) };
  };
  s.release = () => { s.mode = ""; for (const go of s.held.splice(0)) go(); return true; };
  return true;
})()`;

/**
 * In the page, before anything runs: the PDF engine's edits held on their way to it while `__engine.hold`, or stopping it
 * while `__engine.stop`, and how many it was given (`asked`) and has answered (`answered`).
 */
const HOLD_ENGINE = `(() => {
  const e = (globalThis.__engine = { hold: false, stop: false, held: [], asked: 0, answered: 0 });
  const heard = new WeakSet();
  const edits = new Set();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, ...rest) {
    if (m?.method === "apply_pdf_ops") {
      e.asked++;
      edits.add(m.id);
      if (!heard.has(this)) heard.add(this), this.addEventListener("message", (r) => void (edits.delete(r.data?.id) && e.answered++));
    }
    if (e.stop && m?.method === "apply_pdf_ops") return void setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: { id: m.id, ok: false, crashed: true, error: "stopped" } })));
    if (e.hold && m?.method === "apply_pdf_ops") return void e.held.push(() => post.call(this, m, ...rest));
    return post.call(this, m, ...rest);
  };
  e.release = () => { e.hold = false; for (const go of e.held.splice(0)) go(); return true; };
})();`;

/** Presses the PDF's tool named `label` where the file is Expanded, once it is there. */
async function press(p, label) {
  const b = `[...document.querySelectorAll('${FULL} button')].find((b) => b.getAttribute("aria-label") === ${J(label)} || b.textContent.trim() === ${J(label)})`;
  await p.until(`!!(${b})`, 30_000);
  await p.run(`(${b}.click(), true)`);
}
/** Turns the PDF's editing on where it is Expanded. */
async function editPdf(p) {
  await p.until(`!!document.querySelector('${FULL} .pdfe-toggle')`, 30_000);
  await p.run(`(document.querySelector('${FULL} .pdfe-toggle').click(), true)`);
  await p.until(`!!document.querySelector('${FULL} .pdfe-bar')`, 30_000);
}
const pageBox = (p) => p.run(`(() => { const r = document.querySelector('${FULL} .dla-pdf-page').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
/** Draws a box on the PDF's page: a mark with no words, staged as it is let go. */
async function drawBox(p) {
  await press(p, "Draw");
  const box = `[...document.querySelectorAll('button, [role^=menuitem]')].find((b) => b.getAttribute("aria-label") === "Box" || b.textContent.trim() === "Box")`;
  await p.until(`!!(${box})`);
  await p.run(`(${box}.click(), true)`);
  const b = await pageBox(p);
  await p.page.mouse.move(b.x + b.w * 0.2, b.y + 120);
  await p.page.mouse.down();
  await p.page.mouse.move(b.x + b.w * 0.35, b.y + 150, { steps: 4 });
  await p.page.mouse.move(b.x + b.w * 0.5, b.y + 180, { steps: 4 });
  await p.page.mouse.up();
}
/** Types `words` over what the form's field `name` holds, and leaves it open. */
async function fillField(p, name, words) {
  await p.page.click(`${FULL} .pdfe-overlay [data-field=${name}]`);
  await p.until(`document.activeElement?.matches("input[data-field=${name}]")`);
  await p.page.keyboard.press(p.all);
  await over(p, words);
}
/** Types `words` over what is chosen; none: clears it. */
const over = (p, words) => (words ? p.page.keyboard.type(words) : p.page.keyboard.press("Backspace"));

/**
 * One editor's edit: `open` types `words` in its box (`box`) and leaves it open, `held` says the pause saves them by
 * itself (so a save is on its way as the file moves), `done` leaves the box as a person would. `typed: false`: no words.
 */
const EDITORS = [
  {
    key: "xlsx",
    ready: '.dlv-grid td[data-cell="2:1"]',
    held: true,
    box: ".dlv-cell-input",
    async open(p, words) {
      await p.page.dblclick(`${FULL} .dlv-grid td[data-cell="2:1"]`);
      await p.until(`document.activeElement?.matches(".dlv-cell-input")`);
      await p.page.keyboard.press(p.all);
      await p.page.keyboard.type(words);
    },
    done: (p) => p.page.click(`${LIVE} .dlv-grid td[data-cell="4:1"]`),
  },
  {
    key: "docx",
    ready: ".dlv-office-doc [data-block] [data-text]",
    held: true,
    box: "textarea.dlv-office-edit",
    async open(p, words) {
      const at = await p.run(`(() => { const t = [...document.querySelectorAll('${FULL} .dlv-office-doc [data-block] [data-text]')].filter((e) => e.textContent.trim().length > 40)[0]; t.setAttribute("data-t", "para"); return t.closest("[data-block]").dataset.block; })()`);
      assert.ok(at, "a paragraph to edit");
      await p.page.click(`${FULL} [data-t=para]`);
      await p.until(`document.activeElement?.matches("textarea.dlv-office-edit")`);
      await p.page.keyboard.press("Home");
      await p.page.keyboard.type(words);
    },
    async done(p) {
      await p.run(`(() => { const t = [...document.querySelectorAll('${LIVE} .dlv-office-doc [data-block] [data-text]')].filter((e) => e.textContent.trim().length > 40).at(-1); t.setAttribute("data-t", "next"); return true; })()`);
      await p.page.click(`${LIVE} [data-t=next]`);
    },
  },
  {
    // A cell being typed is never cut by the save: nothing is on its way, the words are the open draft's alone.
    key: "csv",
    ready: '.dla-grid-row:nth-child(3) [aria-colindex="3"]',
    held: false,
    box: "textarea.dla-grid-in",
    async open(p, words) {
      await p.page.dblclick(`${FULL} .dla-grid-row:nth-child(3) [aria-colindex="3"]`);
      await p.until(`document.activeElement?.matches("textarea.dla-grid-in")`);
      await p.page.keyboard.press(p.all);
      await p.page.keyboard.type(words);
    },
    done: (p) => p.page.click(`${LIVE} .dla-grid-row:nth-child(5) [aria-colindex="3"]`),
  },
  {
    key: "md",
    ready: ".dla-md-body h1",
    held: true,
    box: ".dla-ed-text",
    async open(p, words) {
      await p.run(`([...document.querySelectorAll('${FULL} button')].find((b) => b.getAttribute("aria-label") === "Edit").click(), true)`);
      await p.until(`document.activeElement?.matches(".dla-ed-text")`);
      await p.page.keyboard.type(words);
    },
    done: () => {},
  },
  {
    // No box: a mark staged by the PDF editor, held by its controller.
    key: "pdf",
    ready: ".dla-pdf-canvas",
    held: true,
    typed: false,
    async open(p) {
      await editPdf(p);
      await drawBox(p);
    },
    done: () => {},
  },
];

/**
 * A PDF's boxes whose words are staged only as they are left: `first` makes another edit (and turns editing on), `open`
 * types in the box and leaves it open, `another` stages one more edit with no press and no focus, `kept` waits for the
 * words in the file opened afresh, being edited.
 */
const PDF_BOXES = [
  {
    key: "pdf",
    name: "a PDF text box",
    ready: ".dla-pdf-canvas",
    box: "textarea.pdfe-typing",
    first: drawBox,
    async open(p, words) {
      await press(p, "Text box");
      const b = await pageBox(p);
      await p.page.mouse.click(b.x + b.w * 0.2, b.y + 260);
      await p.until(`document.activeElement?.matches("textarea.pdfe-typing")`);
      await p.page.keyboard.type(words);
    },
    another: null,
    kept: (p, words) => p.until(`[...document.querySelectorAll('${FULL} .pdfe-mark')].some((m) => m.title.includes(${J(words)}))`, 30_000),
  },
  {
    key: "form",
    name: "a PDF form field",
    ready: ".dla-pdf-canvas",
    box: ".pdfe-overlay input[data-field=company]",
    async first(p, words) {
      await press(p, "Fill form");
      await fillField(p, "contact", words);
      await p.page.keyboard.press("Enter");
    },
    async open(p, words) {
      if (!(await p.run(`!!document.querySelector('${FULL} .pdfe-overlay [data-field=company]')`))) await press(p, "Fill form");
      await fillField(p, "company", words);
    },
    another: (p, words) => p.run(`(() => { const f = document.querySelector('${LIVE} .pdfe-overlay input[data-field=contact]'); f.value = ${J(words)}; f.dispatchEvent(new InputEvent("input", { bubbles: true })); f.dispatchEvent(new FocusEvent("blur")); return true; })()`),
    async kept(p, words) {
      await press(p, "Fill form");
      await p.until(`document.querySelector('${FULL} .pdfe-overlay input[data-field=company]')?.value === ${J(words)}`, 30_000);
    },
  },
];

/** A PDF's edits no box holds: `pick` makes one another value than the file's, and says which; `kept` waits for it. */
const PLAN = `document.querySelector('${FULL} .pdfe-overlay select[data-field=plan]')`;
const AGREE = `document.querySelector('${FULL} .pdfe-overlay [data-field=agree] input')`;
const MARKS = `document.querySelectorAll('${FULL} .pdfe-overlay [data-mark]').length`;
const PDF_PICKS = [
  {
    key: "picks",
    name: "a PDF checkbox pressed",
    ready: ".dla-pdf-canvas",
    async pick(p) {
      await press(p, "Fill form");
      await p.until(`!!${AGREE}`);
      const want = !(await p.run(`${AGREE}.checked`));
      await p.page.click(`${FULL} .pdfe-overlay [data-field=agree]`);
      return want;
    },
    async kept(p, want) {
      await press(p, "Fill form");
      await p.until(`${AGREE}?.checked === ${want}`, 30_000);
    },
  },
  {
    key: "picks",
    name: "a PDF choice made on the page",
    ready: ".dla-pdf-canvas",
    async pick(p) {
      await press(p, "Fill form");
      await p.until(`!!${PLAN}`);
      const want = (await p.run(`${PLAN}.value`)) === "Plus" ? "Premium" : "Plus";
      await p.page.selectOption(`${FULL} .pdfe-overlay select[data-field=plan]`, want);
      return want;
    },
    async kept(p, want) {
      await press(p, "Fill form");
      await p.until(`${PLAN}?.value === ${J(want)}`, 30_000);
    },
  },
  {
    key: "picks",
    name: "a PDF mark drawn",
    ready: ".dla-pdf-canvas",
    async pick(p) {
      const marks = await p.run(MARKS);
      await drawBox(p);
      return marks + 1;
    },
    kept: (p, want) => p.until(`${MARKS} === ${want}`, 30_000),
  },
];

describe(`unsaved edits cross between Expanded and the Side Panel in ${BROWSER}`, { skip }, () => {
  let demo, dir, port, browser, w;
  let log = "";
  before(async () => {
    const tmp = ephemeralTmpdir();
    dir = mkdtempSync(join(tmp, "pill-move-"));
    demo = spawn(process.execPath, [resolve(HERE, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0", "--quiet"], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
    demo.stderr.on("data", (d) => (log += d));
    port = await new Promise((res, rej) => {
      let said = "";
      demo.stdout.on("data", (d) => {
        said += d;
        const p = parseAppPort(said);
        if (p) res(p);
      });
      demo.on("error", rej);
      demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
    });
    w = await seedShowcase(join(dir, "hub"), { log: () => {} });
    const form = { project: w.project, thread: w.thread, name: "Sign-up form.pdf", mime: "application/pdf", bytes: Buffer.from(formPdf()) };
    w.files.form = { deliverable: registerKept(join(dir, "hub"), form), name: form.name };
    for (const [key, name] of [["picks", "Plan form.pdf"], ["twice", "Company form.pdf"]]) w.files[key] = { deliverable: registerKept(join(dir, "hub"), { ...form, name, bytes: Buffer.from(formPdf({ [key]: true })) }), name };
    browser = await launchBrowser();
  });
  after(async () => {
    await browser?.close().catch(() => {});
    if (demo && demo.exitCode === null && demo.signalCode === null) {
      const gone = new Promise((r) => demo.once("exit", r));
      demo.kill("SIGTERM");
      const late = setTimeout(() => demo.kill("SIGKILL"), 5_000);
      await gone;
      clearTimeout(late);
    }
    for (const s of [demo?.stdout, demo?.stderr]) s?.destroy();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const headOf = (key) => {
    const d = hubRead(join(dir, "hub"), "deliverables.get", { deliverable: w.files[key].deliverable });
    return d.head?.id ?? d.deliverable?.head_revision;
  };

  /** Waits for a new head after `was`: a save that landed. */
  const savedAfter = async (key, was, why) => {
    const until = Date.now() + 25_000;
    while (headOf(key) === was && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    assert.notEqual(headOf(key), was, why);
  };
  /** The file changed by someone else: a revision of its own from the file's thread. */
  const changedMeanwhile = (key, mime, content) => {
    const hub = join(dir, "hub");
    const bytes = Buffer.from(content);
    const attachment = uploadKept(hub, w.files[key].name, mime, bytes);
    cmd(hub, "deliverable.commit_revision", { deliverable: w.files[key].deliverable, content_ref: { kind: "attachment", attachment }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: "Changed meanwhile", expect_head: headOf(key) }, w.thread);
  };

  /** A page of its own, with the browser's `moveBefore` or (`plain`) none, what it asked in `asked`. */
  async function opened({ ipad, plain }) {
    // An iPad's screen, a finger on it; opened wide, where the bar has Show beside the thread, then stood upright.
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, ...(ipad ? { screen: { width: 834, height: 1194 }, hasTouch: true } : {}) });
    await ctx.addInitScript(`globalThis.__PILL_TEST__ = true; ${HOLD_ENGINE} ${plain ? "delete Element.prototype.moveBefore;" : ""}`);
    const page = await ctx.newPage();
    const asked = [];
    page.on("dialog", (d) => (asked.push(d.message()), d.dismiss().catch(() => {})));
    const run = (e) => page.evaluate(e);
    const until = (e, ms = 15_000) => page.waitForFunction(e, null, { timeout: ms, polling: 50 }).catch((err) => { throw new Error(`not in time: ${e}\n${err.message}`); });
    await page.goto(`http://127.0.0.1:${port}/?mode=ink`);
    await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')`, 30_000);
    await run(HOLD);
    const all = (await run(`/Mac/.test(navigator.platform)`)) ? "Meta+a" : "Control+a";
    return { ctx, page, asked, run, until, all, ipad };
  }

  /** The file beside its thread, then Expanded: Back is the Side Panel, the same mount (marked `__dlv`). */
  async function expanded(p, e) {
    await awayFromFiles(p);
    await p.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[e.key].deliverable)} } })`);
    await p.until(`!!document.querySelector(${J(`${FULL} ${e.ready}`)}) && !!document.querySelector('${FULL} .dlv-beside')`, 45_000);
    await p.run(`(document.querySelector('${FULL} .dlv-beside').click(), true)`);
    await p.until(`!!document.querySelector('${PANEL} .dlv-expand')`);
    await p.run(`(document.querySelector('${PANEL} .dlv-expand').click(), true)`);
    await p.until(`!!document.querySelector(${J(`${FULL} ${e.ready}`)})`);
    if (p.ipad) {
      await p.page.setViewportSize({ width: 834, height: 1194 });
      await p.until(`innerWidth === 834 && !!document.querySelector(${J(`${FULL} ${e.ready}`)})`);
    }
    await p.run(`((window.__dlv = document.querySelector('${FULL}')), true)`);
  }

  const same = (p, sel) => p.run(`document.querySelector(${J(sel)}) === window.__dlv`);
  /** The words are in the file as it is drawn: in a box of it still open, or written into it. */
  const has = (p, words) => p.run(`(() => { const d = document.querySelector('${LIVE}'); return !!d && [d.textContent, ...[...d.querySelectorAll("input, textarea")].map((b) => b.value)].some((t) => t.includes(${J(words.trim())})); })()`);
  /** A step through the session, and how long the file took to be there. */
  const step = async (p, way, sel) => {
    const t0 = Date.now();
    await p.run(`(history.${way}(), true)`);
    await p.until(`!!document.querySelector('${sel}')`, 20_000);
    return `${way} ${Date.now() - t0}ms`;
  };
  /** The file left for another screen that does not hold it. */
  const leave = (p) => p.run(`(__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
  const asked = async (p, n, why) => {
    const until = Date.now() + 10_000;
    while (p.asked.length < n && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.equal(p.asked.length, n, why);
  };
  const boxed = (p, e) => p.run(`(() => { const b = document.querySelector(${J(`${LIVE} ${e.box}`)}); return b ? b.value : null; })()`);

  const FORMS = [
    ["a desktop", { ipad: false }],
    ["an iPad upright", { ipad: true }],
  ];
  const ipad = (at) => (at.ipad ? "ipad " : "desk ");
  for (const [form, at] of FORMS)
    for (const plain of [false, true]) {
      // Words of this pass's own: the files are the showcase's, shared, and the same words again are no edit.
      const mine = (e) => `Crossed ${e.key} ${ipad(at)}${plain ? "plain" : "own"}. `;
      // Chrome says `blur` as a focused box is taken out of the page, so the box writes its words into the file; WebKit
      // says none, and `moveBefore` keeps the focus: there the box is left open as it was.
      const boxStays = !(BROWSER === "chromium" && plain);
      describe(`${form}, ${plain ? "no moveBefore" : "the browser's own moves"}`, () => {
        /** `body` on a page of its own, so an edit one leaves unsaved never holds the next; what is on it if it fails. */
        const onPage = async (t, body) => {
          const p = await opened({ ...at, plain });
          try {
            await body(p);
          } catch (err) {
            t.diagnostic(`on the page: ${J(await p.run(`({ hash: location.hash, files: [...document.querySelectorAll('${LIVE}')].map((d) => [d.dataset.placement, d.querySelector(".dlv-save")?.textContent, !!d.closest(".dlv-park")]), on: document.activeElement?.className, held: __saves.held.length, failed: __saves.failed, boxes: [...document.querySelectorAll('${LIVE} :is(input, textarea)')].map((b) => [b.className, b.value.slice(0, 60)]) })`).catch((e) => String(e)))} asked: ${J(p.asked)}`);
            throw err;
          } finally {
            await p.ctx.close();
          }
        };

        for (const e of EDITORS)
          test(`${e.key}: words left in the open box, Back and Forward: the same mount, nothing asked, then saved`, { timeout: 180_000 }, (t) => onPage(t, async (p) => {
            if (plain) assert.equal(await p.run(`typeof Element.prototype.moveBefore`), "undefined");
            else t.diagnostic(`moveBefore: ${await p.run(`typeof Element.prototype.moveBefore`)}`);
            await expanded(p, e);
            const was = headOf(e.key);
            await p.run(`((__saves.mode = "hold"), true)`);
            const typed = e.typed !== false;
            const words = mine(e);
            await e.open(p, words);
            if (e.held) await p.until(`__saves.held.length > 0`, 20_000);
            const box = typed ? await boxed(p, e) : null;
            if (typed) assert.ok(await has(p, words), "typed");
            if (typed && boxStays) assert.ok(box?.includes(words), `in its box: ${box}`);
            const took = [];

            for (const [way, sel] of [["back", PANEL], ["forward", FULL], ["back", PANEL]]) {
              took.push(await step(p, way, sel));
              assert.equal(await same(p, sel), true, `${way}: the same mount`);
              if (typed) assert.ok(await has(p, words), `${way}: the words still in the file`);
              if (typed && boxStays) assert.equal(await boxed(p, e), box, `${way}: the box still open with them`);
            }
            t.diagnostic(took.join(", "));
            t.diagnostic(`after the moves the keyboard is on: ${await p.run(`document.activeElement?.className || document.activeElement?.tagName`)}`);
            assert.deepEqual(p.asked, [], "nothing asked");
            assert.equal(headOf(e.key), was, "nothing committed by the move");

            // Let go: saved by itself, or once the box is left (no blur came as the node was moved).
            await p.run(`__saves.release()`);
            await e.done(p);
            const until = Date.now() + 25_000;
            while (headOf(e.key) === was && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
            assert.notEqual(headOf(e.key), was, "the edit is saved");
            if (typed) {
              // Opened afresh from the hub, by a page that never held the edit.
              const fresh = await opened({ ...at, plain });
              try {
                await fresh.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[e.key].deliverable)} } })`);
                await fresh.until(`(document.querySelector('${FULL}')?.textContent ?? "").includes(${J(words.trim())})`, 45_000);
              } finally {
                await fresh.ctx.close();
              }
            }
            assert.deepEqual(p.asked, [], "nothing asked");
          }));

        test("a save that failed: the move asks nothing; its words and its fault go with the file", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          const e = EDITORS.find((x) => x.key === "md");
          await expanded(p, e);
          const was = headOf(e.key);
          await p.run(`((__saves.mode = "fail"), true)`);
          await e.open(p, `Failed ${mine(e)}`);
          await p.until(`__saves.failed > 0`, 20_000);
          const words = await boxed(p, e);
          await step(p, "back", PANEL);
          assert.equal(await same(p, PANEL), true, "the same mount");
          assert.equal(await boxed(p, e), words, "the words still in their box");
          assert.deepEqual(p.asked, [], "nothing asked");
          assert.equal(headOf(e.key), was);
          // Leaving the file for good still asks: that move does not keep it mounted.
          await p.run(`(__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
          const until = Date.now() + 10_000;
          while (!p.asked.length && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
          assert.equal(p.asked.length, 1, "another screen: asked, once");
          assert.equal(await same(p, PANEL), true, "a no keeps the file");
          await p.run(`__saves.release()`);
          await p.page.click(`${PANEL} ${e.box}`);
          await p.page.keyboard.type("x");
          while (headOf(e.key) === was && Date.now() < until + 20_000) await new Promise((r) => setTimeout(r, 200));
          assert.notEqual(headOf(e.key), was, "saved once the hub takes it");
        }));

        test("a save refused as the file changed meanwhile: the move asks nothing; its words and the conflict go with the file", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          const e = EDITORS.find((x) => x.key === "md");
          const said = `(document.querySelector('${LIVE}')?.textContent ?? "").includes("A newer version was saved meanwhile")`;
          await expanded(p, e);
          await p.run(`((__saves.mode = "hold"), true)`);
          await e.open(p, `Refused ${mine(e)}`);
          await p.until(`__saves.held.length > 0`, 20_000);
          const words = await boxed(p, e);
          changedMeanwhile(e.key, "text/markdown", `# Launch plan\n\nChanged meanwhile, ${mine(e).trim()}\n`);
          const theirs = headOf(e.key);
          await p.run(`__saves.release()`);
          await p.until(said, 20_000);
          for (const [way, sel] of [["back", PANEL], ["forward", FULL], ["back", PANEL]]) {
            await step(p, way, sel);
            assert.equal(await same(p, sel), true, `${way}: the same mount`);
            assert.equal(await boxed(p, e), words, `${way}: the words still in their box`);
            assert.equal(await p.run(said), true, `${way}: the conflict still said`);
          }
          assert.deepEqual(p.asked, [], "nothing asked");
          await leave(p);
          await asked(p, 1, "another screen: asked, once");
          assert.equal(await same(p, PANEL), true, "a no keeps the file");
          assert.equal(await boxed(p, e), words, "and its words");
          assert.equal(headOf(e.key), theirs, "nothing written over the newer version");
        }));

        test("a PDF mark whose save failed: the move does not call it saved, and leaving asks", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          const e = EDITORS.find((x) => x.key === "pdf");
          await expanded(p, e);
          await p.run(`((__saves.mode = "fail"), true)`);
          await e.open(p);
          await p.until(`__saves.failed > 0`, 20_000);
          await step(p, "back", PANEL);
          assert.deepEqual(p.asked, [], "the move asks nothing");
          await leave(p);
          await asked(p, 1, "another screen: asked, once");
          assert.equal(await same(p, PANEL), true, "a no keeps the file");
        }));

        /** The file opened afresh from the hub, by a page that never held the edit, and edited: its box has `words`. */
        const reopened = async (e, words) => {
          const fresh = await opened({ ...at, plain });
          try {
            await fresh.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files[e.key].deliverable)} } })`);
            await fresh.until(`!!document.querySelector(${J(`${FULL} ${e.ready}`)})`, 45_000);
            await editPdf(fresh);
            await e.kept(fresh, words);
          } finally {
            await fresh.ctx.close();
          }
        };

        test("a PDF save refused as the file changed meanwhile: the move keeps its open words and the conflict; the download has them", { timeout: 180_000 }, (t) => onPage(t, async (p) => {
          const e = { ...PDF_BOXES.find((x) => x.key === "pdf"), key: "form" };
          const words = `Conflict ${mine(e)}`.trim();
          const said = `(document.querySelector('${LIVE}')?.textContent ?? "").includes("This PDF changed since you opened it")`;
          await expanded(p, e);
          await editPdf(p);
          await p.run(`((__saves.mode = "hold"), true)`);
          await e.first(p);
          await p.until(`__saves.held.length > 0`, 20_000);
          await e.open(p, words);
          changedMeanwhile(e.key, "application/pdf", Buffer.concat([Buffer.from(formPdf()), Buffer.from(`% ${words}\n`)]));
          const theirs = headOf(e.key);
          await p.run(`__saves.release()`);
          await p.until(said, 20_000);
          for (const [way, sel] of [["back", PANEL], ["forward", FULL]]) {
            await step(p, way, sel);
            assert.equal(await same(p, sel), true, `${way}: the same mount`);
            assert.equal(await boxed(p, e), words, `${way}: the words still in their box`);
            assert.equal(await p.run(said), true, `${way}: the conflict still said`);
          }
          assert.deepEqual(p.asked, [], "nothing asked");

          const [file] = await Promise.all([p.page.waitForEvent("download"), press(p, "Download my version")]);
          const g = await import(new URL("../src/deliverables/pdf/wasm/pill_pdf_wasm.js", import.meta.url).href);
          g.initSync({ module: readFileSync(new URL("../src/deliverables/pdf/wasm/pill_pdf_wasm_bg.wasm", import.meta.url)) });
          const marks = g.inspect_pdf(new Uint8Array(readFileSync(await file.path()))).annotations;
          assert.ok(marks.some((m) => (m.contents ?? "").includes(words)), `the copy has the words typed: ${J(marks.map((m) => [m.subtype, m.contents]))}`);
          assert.equal(await boxed(p, e), words, "still in their box");

          await leave(p);
          await asked(p, 1, "another screen: asked, once");
          assert.equal(await same(p, FULL), true, "a no keeps the file");
          assert.equal(await boxed(p, e), words, "and its words");
          assert.equal(headOf(e.key), theirs, "nothing written over the newer version");
        }));

        for (const e of PDF_BOXES)
          test(`${e.name}: typed, then the page hidden: saved with no blur`, { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            const words = `Hidden ${mine(e)}typed`;
            await expanded(p, e);
            await editPdf(p);
            await e.open(p, words);
            const was = headOf(e.key);
            await p.run(`(Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }), document.dispatchEvent(new Event("visibilitychange")), true)`);
            await savedAfter(e.key, was, "saved as it was hidden");
            await reopened(e, words);
          }));

        // What the form's font can't hold: the engine refuses it, and the field keeps it, marked.
        const HAN = "東京";
        const FORM = PDF_BOXES.find((x) => x.key === "form");
        const COMPANY = `document.querySelector('${LIVE} .pdfe-overlay [data-field=company]')`;
        const marked = `${COMPANY}?.hasAttribute("data-refused") && (${COMPANY}.value || ${COMPANY}.textContent) === ${J(HAN)}`;
        const toggle = (p) => p.run(`(document.querySelector('${LIVE} .pdfe-toggle').click(), true)`);
        /** The form Expanded and being filled, its company's field given what the engine refuses, by the keys, and left. */
        const refusedCompany = async (p) => {
          await expanded(p, FORM);
          await editPdf(p);
          await press(p, "Fill form");
          const own = await p.run(`${COMPANY}.value`);
          await fillField(p, "company", HAN);
          await p.page.keyboard.press("Enter");
          await p.until(marked);
          return own;
        };
        const gone = (p) => p.until(`!document.querySelector('${LIVE}')`, 30_000);

        test("a PDF form value the engine refuses: Done stays, and leaving asks; a no keeps it", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          await refusedCompany(p);
          const was = headOf("form");
          await toggle(p);
          await new Promise((r) => setTimeout(r, 1_000));
          assert.equal(await p.run(`!!document.querySelector('${FULL} .pdfe-bar') && ${marked}`), true, "Done stays, with it");
          assert.deepEqual(p.asked, [], "Done asks nothing");
          await step(p, "back", PANEL);
          await p.until(marked);
          assert.deepEqual(p.asked, [], "nor does the move");
          await leave(p);
          await asked(p, 1, "leaving asks, once");
          assert.equal(await same(p, PANEL), true, "a no keeps the file");
          assert.equal(await p.run(marked), true, "and the value");
          assert.equal(headOf("form"), was, "nothing saved");
        }));

        test("a PDF form value the engine refuses, then Revert: nothing is left to ask about", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          const own = await refusedCompany(p);
          const was = headOf("form");
          // Typed over since, and its box moved with no focus where the browser drops it: Revert is for all of it.
          await p.page.click(`${FULL} .pdfe-overlay [data-field=company]`);
          await p.page.keyboard.press("End");
          await p.page.keyboard.type("!");
          await step(p, "back", PANEL);
          await step(p, "forward", FULL);
          // The press on Revert submits nothing on its way: with the engine held, a value sent now would keep Revert out.
          await p.run(`((__engine.hold = true), true)`);
          await p.page.click(`${FULL} .pdfe-said [data-revert]`);
          await p.until(`!${COMPANY}.hasAttribute("data-refused") && ${COMPANY}.value === ${J(own)} && !document.querySelector('${FULL} .pdfe-said')`);
          assert.equal(await p.run(`__engine.held.length`), 0, "nothing sent to the engine");
          await p.run(`__engine.release()`);
          await leave(p);
          await gone(p);
          assert.deepEqual(p.asked, [], "nothing asked");
          assert.equal(headOf("form"), was, "and nothing saved");
        }));

        test("a PDF form value the engine refuses, typed over and back to the same: still unsaved", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          await refusedCompany(p);
          await p.page.click(`${FULL} .pdfe-overlay [data-field=company]`);
          await p.page.keyboard.press("End");
          await p.page.keyboard.type("x");
          await p.page.keyboard.press("Backspace");
          assert.equal(await p.run(`${COMPANY}.value`), HAN, "the same words again");
          // Left with the keys still in the field.
          await leave(p);
          await asked(p, 1, "asked, once");
          assert.equal(await same(p, FULL), true, "a no keeps the file");
          assert.equal(await p.run(marked), true, "and the value");
        }));

        /** The engine let go, and every edit it was given answered and drawn: the late one too, before the file is left. */
        const engineDone = async (p) => {
          await p.run(`__engine.release()`);
          await p.until(`__engine.answered > 0 && __engine.answered === __engine.asked`);
          await p.run(`new Promise((r) => setTimeout(r, 300))`);
          await p.until(`__engine.answered === __engine.asked`);
        };
        test("a PDF field's own value typed back before the engine answered: that is what is saved", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          await expanded(p, FORM);
          await editPdf(p);
          await press(p, "Fill form");
          const own = await p.run(`${COMPANY}.value`);
          await p.run(`((__engine.hold = true), true)`);
          await fillField(p, "company", "Mistyped Co");
          await p.page.keyboard.press("Enter");
          await p.until(`__engine.held.length > 0`);
          await fillField(p, "company", own);
          await p.page.keyboard.press("Enter");
          await engineDone(p);
          assert.equal(await p.run(`${COMPANY}.value`), own, "the value typed last, still shown");
          await leave(p);
          await gone(p);
          assert.deepEqual(p.asked, [], "nothing asked");
          await reopened(FORM, own);
        }));

        for (const e of PDF_PICKS)
          test(`${e.name}, the file left while the engine still stages it: it waits, asks nothing, and it is saved`, { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await expanded(p, e);
            await editPdf(p);
            const was = headOf(e.key);
            await p.run(`((__engine.hold = true), true)`);
            const want = await e.pick(p);
            await p.until(`__engine.held.length > 0`);
            await leave(p);
            await new Promise((r) => setTimeout(r, 500));
            assert.equal(await same(p, FULL), true, "the file stays while its edit is being staged");
            assert.equal(headOf(e.key), was, "nothing saved yet");
            await p.run(`__engine.release()`);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
            assert.notEqual(headOf(e.key), was, "saved before it went");
            await reopened(e, want);
          }));

        test("a PDF form value the engine refuses, its field entered and left as it is: tried again, still kept", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
          await refusedCompany(p);
          await p.until(`__engine.answered === __engine.asked`);
          const asked = await p.run(`__engine.asked`);
          await p.page.click(`${FULL} .pdfe-overlay [data-field=company]`);
          await p.until(`document.activeElement?.matches("input[data-field=company]")`);
          await p.page.keyboard.press("Enter");
          await p.until(`__engine.asked > ${asked} && __engine.answered === __engine.asked`);
          assert.equal(await p.run(marked), true, "refused again: still shown, marked");
          await p.page.click(`${FULL} .pdfe-said [data-revert]`);
          await leave(p);
          await gone(p);
          assert.deepEqual(p.asked, [], "nothing asked");
        }));

        /** The form whose company's field is in two boxes of the page, Expanded and being filled. */
        const TWICE = {
          key: "twice",
          ready: ".dla-pdf-canvas",
          async kept(p, words) {
            await press(p, "Fill form");
            await p.until(`${BOXES}.length === 2 && ${BOXES}.every((b) => b.value === ${J(words)})`, 30_000);
          },
        };
        const BOXES = `[...document.querySelectorAll('${FULL} .pdfe-overlay input[data-field=company]')]`;
        const inTwo = async (p) => {
          await expanded(p, TWICE);
          await editPdf(p);
          await press(p, "Fill form");
          await p.until(`${BOXES}.length === 2`);
        };
        /** Enters the second box, still showing the refused `words`, by `how` (a press, or the keys), and leaves it as it is. */
        const throughSecond = async (p, words, how) => {
          const second = p.page.locator(`${FULL} .pdfe-overlay input[data-field=company]`).nth(1);
          await (how === "press" ? second.click() : second.focus());
          await p.until(`document.activeElement === ${BOXES}[1]`);
          assert.equal(await p.run(`${BOXES}[1].value`), words, "the other still shows what was refused");
          await p.page.keyboard.press("Enter");
          await new Promise((r) => setTimeout(r, 300));
          await p.until(`__engine.answered === __engine.asked`);
        };
        const refusedInBoth = (words) => `${BOXES}.every((b) => b.value === ${J(words)} && b.hasAttribute("data-refused"))`;

        if (!at.ipad)
          test("a PDF field in two boxes, a correction left in one with no blur: the other, passed through, never saves the refused value over it", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            const [old, right] = [`Old ${plain ? "plain" : "own"}`, `New ${plain ? "plain" : "own"}`];
            await inTwo(p);
            // Refused as the engine stopped on it: tried again, it would be taken.
            await p.run(`((__engine.stop = true), true)`);
            await fillField(p, "company", old);
            await p.page.keyboard.press("Enter");
            await p.until(refusedInBoth(old));
            await p.run(`((__engine.stop = false), true)`);
            // Typed, and the focus gone with no blur, as a move leaves it in WebKit; the other entered by the keys, since a
            // press anywhere submits the words that wait.
            await p.run(`(() => { const b = ${BOXES}[0]; b.value = ${J(right)}; b.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
            await throughSecond(p, old, "keys");
            assert.equal(await p.run(`${BOXES}[0].value`), right, "the correction still in its box");
            await leave(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
            await reopened(TWICE, right);
          }));

        if (!at.ipad)
          test("a PDF field in two boxes, a correction held by a conflict in one: the other, passed through, leaves it for the download", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            const right = `Good ${plain ? "plain" : "own"}`;
            const said = `(document.querySelector('${LIVE}')?.textContent ?? "").includes("This PDF changed since you opened it")`;
            await inTwo(p);
            await p.run(`((__saves.mode = "hold"), true)`);
            await fillField(p, "company", `First ${plain ? "plain" : "own"}`);
            await p.page.keyboard.press("Enter");
            await p.until(`__saves.held.length > 0`, 20_000);
            await fillField(p, "company", HAN);
            await p.page.keyboard.press("Enter");
            await p.until(refusedInBoth(HAN));
            changedMeanwhile("twice", "application/pdf", Buffer.concat([Buffer.from(formPdf({ twice: true })), Buffer.from(`% ${right}\n`)]));
            await p.run(`__saves.release()`);
            await p.until(said, 20_000);
            await fillField(p, "company", right);
            await p.page.keyboard.press("Enter");
            await throughSecond(p, HAN, "press");
            assert.equal(await p.run(`${BOXES}[0].value`), right, "the correction still in its box");

            const [file] = await Promise.all([p.page.waitForEvent("download"), press(p, "Download my version")]);
            const g = await import(new URL("../src/deliverables/pdf/wasm/pill_pdf_wasm.js", import.meta.url).href);
            g.initSync({ module: readFileSync(new URL("../src/deliverables/pdf/wasm/pill_pdf_wasm_bg.wasm", import.meta.url)) });
            const fields = g.inspect_pdf(new Uint8Array(readFileSync(await file.path()))).form_fields;
            assert.equal(fields.find((f) => f.name === "company")?.value, right, "the copy has the correction");
            assert.equal(await p.run(`document.querySelector('${LIVE}').textContent.includes("isn't in the download")`), false, "nothing said left out");
          }));

        if (!at.ipad)
          test("a PDF field in two boxes put right in one: the other, left still showing what was refused, never sends it again", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await inTwo(p);
            await fillField(p, "company", HAN);
            await p.page.keyboard.press("Enter");
            await p.until(refusedInBoth(HAN));
            await p.run(`((__engine.hold = true), true)`);
            const right = `Both ${plain ? "plain" : "own"}`;
            await fillField(p, "company", right);
            await p.page.locator(`${FULL} .pdfe-overlay input[data-field=company]`).nth(1).click();
            await p.until(`document.activeElement === ${BOXES}[1] && __engine.held.length > 0`);
            assert.equal(await p.run(`${BOXES}[1].value`), HAN, "the other still shows what was refused");
            const held = await p.run(`__engine.held.length`);
            await p.page.keyboard.press("Enter");
            await engineDone(p);
            assert.equal(held, 1, "one value on its way");
            await p.until(`${BOXES}.every((b) => b.value === ${J(right)} && !b.hasAttribute("data-refused"))`);
            await leave(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
          }));

        /** The form beside its thread, a step smaller: its company's field opens the sheet, which `words` go through. */
        const sheeted = async (p) => {
          await step(p, "back", PANEL);
          await p.page.click(`${PANEL} button[aria-label="Zoom out"]`);
          await p.until(`${COMPANY}?.matches("button")`);
        };
        const throughSheet = async (p, words) => {
          await p.run(`(${COMPANY}.click(), true)`);
          await p.until(`document.activeElement?.matches("[data-fsheet-input]")`);
          await p.page.keyboard.press(p.all);
          await over(p, words);
          await p.page.click(`${PANEL} .pdfe-fsheet-done`);
          await p.until(`!document.querySelector(".pdfe-fsheet")`);
        };
        if (at.ipad)
          test("a PDF field's own value typed back in the sheet before the engine answered: that is what is saved", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await expanded(p, FORM);
            await editPdf(p);
            await press(p, "Fill form");
            await sheeted(p);
            const own = await p.run(`${COMPANY}.textContent`);
            await p.run(`((__engine.hold = true), true)`);
            await throughSheet(p, "Mistyped Co");
            await p.until(`__engine.held.length > 0`);
            await throughSheet(p, own);
            await engineDone(p);
            assert.equal(await p.run(`${COMPANY}.textContent`), own, "the value typed last, still shown");
            await leave(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
            await reopened(FORM, own);
          }));

        if (at.ipad)
          test("a PDF field typed over and back in the sheet while its value is on its way: still unsaved, and saved as the file is left", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await expanded(p, FORM);
            await editPdf(p);
            await press(p, "Fill form");
            await sheeted(p);
            const words = `Twice ${plain ? "plain" : "own"}`;
            await p.run(`((__engine.hold = true), ${COMPANY}.click(), true)`);
            await p.until(`document.activeElement?.matches("[data-fsheet-input]")`);
            await p.page.keyboard.press(p.all);
            await p.page.keyboard.type(words);
            await p.run(`(document.activeElement.blur(), true)`);
            await p.until(`__engine.held.length > 0`);
            await p.page.click(`${PANEL} [data-fsheet-input]`);
            await p.page.keyboard.press("End");
            await p.page.keyboard.type("x");
            await p.page.keyboard.press("Backspace");
            await p.run(`(document.activeElement.blur(), true)`);
            await leave(p);
            await new Promise((r) => setTimeout(r, 500));
            assert.equal(await same(p, PANEL), true, "the file stays while its value is on its way");
            await engineDone(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
            await reopened(FORM, words);
          }));

        if (at.ipad)
          test("a PDF field put right in the sheet, stepped past and back before the engine answered: the newer value shows", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await expanded(p, FORM);
            await editPdf(p);
            await press(p, "Fill form");
            await sheeted(p);
            await throughSheet(p, HAN);
            await p.until(marked);
            const input = (name) => `document.activeElement?.id === "pdfe-fsheet-${name}"`;
            await p.run(`((__engine.hold = true), ${COMPANY}.click(), true)`);
            await p.until(`${input("company")} && document.activeElement.value === ${J(HAN)}`);
            await p.page.keyboard.press(p.all);
            const right = `Right ${ipad(at)}${plain ? "plain" : "own"}`;
            await p.page.keyboard.type(right);
            await p.page.click(`${PANEL} .pdfe-fsheet [aria-label="Next field"]`);
            await p.until(input("contact"));
            await p.until(`__engine.held.length > 0`);
            await p.page.click(`${PANEL} .pdfe-fsheet [aria-label="Previous field"]`);
            await p.until(input("company"));
            assert.equal(await p.run(`document.activeElement.value`), right, "never the refused words again");
            await engineDone(p);
            await p.page.click(`${PANEL} .pdfe-fsheet-done`);
            await p.until(`${COMPANY}.textContent === ${J(right)} && !${COMPANY}.hasAttribute("data-refused")`);
            await leave(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked");
            await reopened(FORM, right);
          }));

        if (at.ipad)
          test("a PDF form value refused from the sheet under a finger: the sheet goes, Done stays, leaving asks", { timeout: 120_000 }, (t) => onPage(t, async (p) => {
            await expanded(p, FORM);
            await editPdf(p);
            await press(p, "Fill form");
            await step(p, "back", PANEL);
            // Beside its thread, a step smaller (fitted there it is within a pixel or two of the least typed in, over it
            // where a scrollbar takes no room), the field is too small to type in: it opens the sheet.
            await p.page.click(`${PANEL} button[aria-label="Zoom out"]`);
            await p.until(`${COMPANY}?.matches("button")`);
            const own = await p.run(`${COMPANY}.textContent`);
            const sheet = async (words) => {
              await p.run(`(${COMPANY}.click(), true)`);
              await p.until(`document.activeElement?.matches("[data-fsheet-input]")`);
              if (words === undefined) return;
              await p.page.keyboard.press(p.all);
              await p.page.keyboard.type(words);
              await p.page.click(`${PANEL} .pdfe-fsheet-done`);
              await p.until(`!document.querySelector(".pdfe-fsheet")`);
            };
            await sheet(HAN);
            await p.until(marked);
            await toggle(p);
            await new Promise((r) => setTimeout(r, 1_000));
            assert.equal(await p.run(`!!document.querySelector('${PANEL} .pdfe-bar') && ${marked}`), true, "Done stays, with it");
            await leave(p);
            await asked(p, 1, "leaving asks, once");
            assert.equal(await same(p, PANEL), true, "a no keeps the file");
            // The sheet again, with it: Revert there, and nothing is left to ask about.
            await sheet();
            assert.equal(await p.run(`document.activeElement.value`), HAN);
            await p.page.click(`${PANEL} .pdfe-fsheet [data-revert]`);
            await p.until(`document.activeElement?.matches("[data-fsheet-input]") && document.activeElement.value === ${J(own)}`);
            await p.page.click(`${PANEL} .pdfe-fsheet-done`);
            await leave(p);
            await gone(p);
            assert.equal(p.asked.length, 1, "nothing more asked");
          }));

        for (const e of PDF_BOXES) {
          // Beside its thread on an iPad the field is too small to type in: its words show in a button, staged as it went.
          const stays = boxStays && !(e.key === "form" && at.ipad);

          test(`${e.name}: typed, another edit saved as it moves: never called saved, and saved as the file is left`, { timeout: 180_000 }, (t) => onPage(t, async (p) => {
            const words = `${mine(e)}typed`;
            await expanded(p, e);
            await editPdf(p);
            let was = headOf(e.key);
            await p.run(`((__saves.mode = "hold"), true)`);
            await e.first(p, `First ${mine(e)}`.trim());
            await p.until(`__saves.held.length > 0`, 20_000);
            await e.open(p, words);
            assert.equal(await boxed(p, e), words, "typed");
            await step(p, "back", PANEL);
            assert.equal(await same(p, PANEL), true, "the same mount");
            assert.ok(await has(p, words), "the words still in the file");
            if (stays) assert.equal(await boxed(p, e), words, "in their box, still open");
            await p.run(`__saves.release()`);
            await savedAfter(e.key, was, "the first edit is saved");
            if (e.another && stays) {
              was = headOf(e.key);
              await e.another(p, `Another ${mine(e)}`.trim());
              await savedAfter(e.key, was, "and one more");
              assert.equal(await boxed(p, e), words, "no other edit writes over the words");
            }
            if (stays) assert.equal(await boxed(p, e), words, "the box still open with them");
            else assert.ok(await has(p, words), "the words still in the file");
            await leave(p);
            await gone(p);
            assert.deepEqual(p.asked, [], "nothing asked: they were saved");
            await reopened(e, words);
          }));

          test(`${e.name}: typed alone, moved, and not saved as the file is left: asked about, and kept`, { timeout: 180_000 }, (t) => onPage(t, async (p) => {
            const words = `Alone ${mine(e)}typed`;
            await expanded(p, e);
            await editPdf(p);
            await p.run(`((__saves.mode = "fail"), true)`);
            await e.open(p, words);
            await step(p, "back", PANEL);
            assert.equal(await same(p, PANEL), true, "the same mount");
            assert.deepEqual(p.asked, [], "the move asks nothing");
            await leave(p);
            await asked(p, 1, "leaving asks, once");
            assert.equal(await same(p, PANEL), true, "a no keeps the file");
            assert.ok(await has(p, words), "and its words");
            await p.run(`__saves.release()`);
            await leave(p);
            await gone(p);
            assert.equal(p.asked.length, 1, "saved this time: nothing more asked");
            await reopened(e, words);
          }));
        }
      });
    }
});
