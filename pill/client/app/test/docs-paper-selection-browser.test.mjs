// A selection on the document's paper, measured in Chrome on the demo hub: what `docs-paper-selection.test.mjs` holds
// to the letter in the stylesheet, here as a page really draws it, read from a screenshot's own pixels.
//
//   - Words selected on the page stand on one soft blue, the same in Dark and in Light (the paper is white in both),
//     and keep their own ink: plain words the paper's, a link its blue, a word set in red its red; a highlight still
//     shows under it.
//   - In a paragraph's box the same blue, over the box's ground.
//   - A link made with ⌘K is blue at once: its words stay selected after Apply, and the selection no longer inks them.
//     (The app's own selection, the theme's text colour as its ground, was near-white on this paper in Dark.)
//   - The same blue and the same inks under a finger, at an iPad's size and a phone's, in the engine a person asks for
//     (playwright-launch.mjs): Chromium in `npm test`'s browser lane; with `PLAYWRIGHT_DIR=<folder with
//     node_modules/playwright>` and `BROWSER=webkit`, WebKit, which draws the page in Safari, the PWA on iOS and
//     iPadOS, and the WKWebView of the phone's, the iPad's and the Mac's apps. What an engine does with
//     `color:currentColor` on a selection is its own, so it is read from each one's pixels.
//
//   CHROME=… node --test test/docs-paper-selection-browser.test.mjs
//   PLAYWRIGHT_DIR=… BROWSER=webkit node --test test/docs-paper-selection-browser.test.mjs     (the second test in WebKit)
//
// Skipped where there is no built hub or no browser, as the other suites measured in a page are.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER } from "./playwright-launch.mjs";
import { DOCX, INK, LINK_INK, LINKED, MAIN, MARKED, MIX_LINE, ON_BOX, ON_PAPER, PAPER, RED, RED_INK, SELECT, WORD, apart, census, pageDrawn, pngPixels, reportDoc, selectOnPage, selectionStyle } from "./docs-paper-selection-probe.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const ready = existsSync(HUB) && !!process.env.CHROME;
const skip = !ready && "needs target/release/pill-hub and CHROME";
// The engine `BROWSER` names is launched from PLAYWRIGHT_DIR, else it is the headless Chrome `CHROME` names.
const engine = existsSync(HUB) && !!(process.env.PLAYWRIGHT_DIR || process.env.CHROME);
const skipEngine = !engine && "needs target/release/pill-hub and CHROME, or PLAYWRIGHT_DIR (with BROWSER=webkit for WebKit)";
const Q = (s) => J(`${PAPER} ${s}`);
const INKS = { ink: INK, link: LINK_INK, red: RED_INK };

test("in Chrome: a selection on the paper is one blue in Dark and in Light, and every word under it keeps its ink", { skip, timeout: 300_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const bytes = await reportDoc();
    const project = rows(app.hub, "project")[0]?.id ?? null;
    const title = `Paper selection ${Date.now().toString(36)}`;
    cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
    const key = (k, code, vk, modifiers = 0) =>
      app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers }).then(() => app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers }));
    const click = async (sel) => {
      const c = await app.run(`(() => { const e = document.querySelector(${sel}); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
      assert.ok(c, `${sel} is on screen`);
      for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    };
    const drawn = () => app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
    /** The page as it is drawn now, and how many of its pixels make one of the page's. */
    const picture = async () => {
      await drawn();
      const { data } = await app.send("Page.captureScreenshot", { format: "png" });
      const img = pngPixels(Buffer.from(data, "base64"));
      return { img, scale: img.w / (await app.run("innerWidth")) };
    };
    const seen = {};

    for (const mode of ["dark", "light"]) {
      const at = (what) => `${mode}: ${what}`;
      // The page before is marked, so the wait is never answered by the document on its way out.
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), window.__leaving = true, true)`);
      await app.send("Page.reload", {});
      await app.until("typeof __pill !== 'undefined' && !window.__leaving && !!document.querySelector('.col')", 30_000);
      const id = registerKept(app.hub, { project, thread, name: `Regional Review (${mode}).docx`, mime: DOCX, bytes });
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
      await app.until(pageDrawn, 45_000);
      await drawn();
      assert.equal(await app.run(`document.documentElement.dataset.mode === "paper"`), mode === "light", at("the mode asked for"));
      assert.equal(await app.run(`getComputedStyle(document.querySelector(${J(PAPER)})).backgroundColor`), "rgb(255, 255, 255)", at("the paper is white"));

      // Words selected on the page, from the link in one paragraph to the red words in the next.
      const parts = { link: { block: 1, words: LINKED }, plain: { block: 1, words: "for the year's figures." }, marked: { block: 2, words: MARKED }, red: { block: 2, words: RED } };
      const sel = await app.run(selectOnPage({ block: 1, words: LINKED }, { block: 2, words: RED }, parts));
      assert.ok(sel && sel.words.startsWith(LINKED) && sel.words.endsWith(RED), at(`the words are selected (${sel?.words})`));
      for (const [block, words] of [[1, LINKED], [1, "Read the"], [2, RED]]) {
        const style = await app.run(selectionStyle(block, words));
        assert.equal(style?.ground, SELECT, at(`"${words}" selected: the paper's blue`));
      }
      const page = await picture();
      assert.equal(await app.run(`getSelection().toString()`), sel.words, at("the words stayed selected while the picture was taken"));
      const plain = census(page.img, sel.parts.plain, page.scale, INKS);
      assert.ok(apart(plain.ground, ON_PAPER) <= 3, at(`plain words stand on the blue (${plain.ground}, wanted ${ON_PAPER})`));
      assert.ok(plain.counts.ink > 40, at(`plain words keep the paper's ink (${plain.counts.ink} pixels of it)`));
      const link = census(page.img, sel.parts.link, page.scale, INKS);
      assert.ok(apart(link.ground, ON_PAPER) <= 3, at(`the link stands on the blue (${link.ground})`));
      assert.ok(link.counts.link > 40, at(`the link keeps its blue while selected (${link.counts.link} pixels of it)`));
      const red = census(page.img, sel.parts.red, page.scale, INKS);
      assert.ok(red.counts.red > 30, at(`the red words keep their red while selected (${red.counts.red} pixels of it)`));
      const marked = census(page.img, sel.parts.marked, page.scale, INKS);
      assert.ok(apart(marked.ground, [255, 255, 0]) >= 30 && apart(marked.ground, ON_PAPER) >= 30, at(`a highlight shows under the selection, and the selection over it (${marked.ground})`));
      await app.run(`(getSelection().removeAllRanges(), true)`);

      // In the paragraph's box: all of its words selected.
      await click(Q('[data-block="2"] [data-text]'));
      await app.until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`, 10_000);
      const box = await app.run(`(() => {
        const t = document.querySelector(${Q('[data-block="2"] textarea')});
        t.focus();
        t.setSelectionRange(0, t.value.length);
        const r = t.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(t).lineHeight) || r.height;
        return { ground: getComputedStyle(t, "::selection").backgroundColor, under: getComputedStyle(t.closest(".dlv-para")).backgroundColor, row: { x: r.left + 2, y: r.top + 2, w: 180, h: Math.min(r.height, line) - 4 } };
      })()`);
      assert.equal(box.ground, SELECT, at("in the box: the paper's blue"));
      assert.equal(box.under, "rgb(246, 248, 252)", at("the box's own ground"));
      const boxed = census((await picture()).img, box.row, page.scale, INKS);
      assert.ok(apart(boxed.ground, ON_BOX) <= 3, at(`in the box the words stand on the blue (${boxed.ground}, wanted ${ON_BOX})`));
      assert.ok(boxed.counts.ink > 40, at(`and keep the paper's ink (${boxed.counts.ink} pixels of it)`));

      // A link made with Ctrl+K on "Levant": after Apply its words stay selected, and are a link's blue at once.
      const from = MIX_LINE.indexOf(WORD);
      await app.run(`(() => { const t = document.querySelector(${Q('[data-block="2"] textarea')}); t.setSelectionRange(${from}, ${from + WORD.length}); t.dispatchEvent(new Event("select")); return true; })()`);
      await key("k", "KeyK", 75, 2);
      const FIELD = J(`${MAIN} .dlv-doclink input[aria-label="Link address"]`);
      await app.until(`document.activeElement === document.querySelector(${FIELD})`, 10_000);
      await app.send("Input.insertText", { text: "pill.dev/levant" });
      await key("Enter", "Enter", 13);
      const made = `[...document.querySelectorAll(${Q('[data-block="2"] .dlv-doc-link')})].find((e) => e.textContent === ${J(WORD)})`;
      await app.until(`!document.querySelector(${J(`${MAIN} .dlv-doclink`)}) && !!${made} && getSelection().toString() === ${J(WORD)}`, 15_000);
      const after = await app.run(`(() => { const r = ${made}.getBoundingClientRect(); return { box: { x: r.left, y: r.top, w: r.width, h: r.height }, noBox: !document.querySelector(${Q("[data-block] textarea")}), own: getComputedStyle(${made}).color }; })()`);
      assert.ok(after.noBox, at("no box opens over the new link"));
      const fresh = census((await picture()).img, after.box, page.scale, INKS);
      assert.ok(apart(fresh.ground, ON_PAPER) <= 3, at(`the new link's words stay selected, on the blue (${fresh.ground})`));
      assert.ok(fresh.counts.link > 20, at(`and are a link's blue at once (${fresh.counts.link} pixels of it; the link's own colour ${after.own})`));

      seen[mode] = { plain: plain.ground, link: link.ground, marked: marked.ground, boxed: boxed.ground, fresh: fresh.ground };
      console.log(`# ${mode}: page ${plain.ground} · link ${link.ground}, ${link.counts.link} px of its blue · red ${red.counts.red} px · over a highlight ${marked.ground} · box ${boxed.ground} · new link ${fresh.ground}, ${fresh.counts.link} px of its blue`);
    }

    for (const k of Object.keys(seen.dark)) assert.ok(apart(seen.dark[k], seen.light[k]) <= 2, `${k}: the same in Dark (${seen.dark[k]}) and in Light (${seen.light[k]})`);
  } finally {
    await app.close();
  }
});

const CELLS = [
  { name: "an iPad in landscape", width: 1366, height: 1024 },
  { name: "a phone", width: 390, height: 844 },
];

test(`in ${BROWSER}, at an iPad's size and a phone's with touch on: the same blue, and every word under it keeps its ink`, { skip: skipEngine, timeout: 300_000 }, async () => {
  const { demoEnv, ephemeralTmpdir, parseAppPort } = await import("./browser.mjs");
  const { cmd, registerKept, rows } = await import("./deliverables-seed.mjs");
  const { launchBrowser } = await import("./playwright-launch.mjs");
  const tmp = ephemeralTmpdir();
  const dir = mkdtempSync(join(tmp, "pill-paper-"));
  const demo = spawn(process.execPath, [resolve(HERE, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0"], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  let browser;
  try {
    const port = await new Promise((res, rej) => {
      let said = "";
      demo.stdout.on("data", (d) => {
        said += d;
        const p = parseAppPort(said);
        if (p) res(p);
      });
      demo.on("error", (e) => rej(new Error(`the demo did not start: ${e.message}`)));
      demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
    });
    const hub = join(dir, "hub");
    const bytes = await reportDoc();
    const project = rows(hub, "project")[0]?.id ?? null;
    const title = `Paper selection ${BROWSER} ${Date.now().toString(36)}`;
    cmd(hub, "thread.create", { project, title, harness: "claude-code" });
    const thread = rows(hub, "thread").find((t) => t.title === title)?.id;
    browser = await launchBrowser();
    console.log(`# ${BROWSER} ${browser.version()}`);
    const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";
    const seen = {};

    for (const cell of CELLS) {
      for (const mode of ["ink", "paper"]) {
        const at = (what) => `${cell.name}, ${mode === "ink" ? "dark" : "light"}: ${what}`;
        const id = registerKept(hub, { project, thread, name: `Regional Review (${BROWSER} ${cell.width} ${mode}).docx`, mime: DOCX, bytes });
        // Firefox has no phone to stand in for (Playwright refuses `isMobile` there): its page is only as narrow.
        const ctx = await browser.newContext({ viewport: { width: cell.width, height: cell.height }, deviceScaleFactor: 2, hasTouch: true, ...(BROWSER === "firefox" ? {} : { isMobile: cell.width <= 600 }) });
        try {
          await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
          const page = await ctx.newPage();
          const run = (expr) => page.evaluate(expr);
          const until = (expr, ms = 20_000) => page.waitForFunction(expr, null, { timeout: ms, polling: 100 });
          /** The page as it is drawn now. */
          const picture = async () => {
            await run(`document.fonts.ready.then(() => ${frames})`);
            return pngPixels(await page.screenshot());
          };
          await page.goto(`http://127.0.0.1:${port}/?mode=${mode}`);
          await until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
          await run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(id)} } })`);
          await until(pageDrawn, 45_000);
          // Touch on is a finger: the page reads a coarse pointer, as the iPad's and the phone's apps do.
          const coarse = await run(`matchMedia("(pointer: coarse)").matches`);
          assert.equal(coarse, true, at(`the pointer is coarse with touch on (${BROWSER})`));
          assert.equal(await run(`getComputedStyle(document.querySelector(${J(PAPER)})).backgroundColor`), "rgb(255, 255, 255)", at("the paper is white"));

          // Words selected on the page, from the link in one line to the red words in the next.
          const parts = { link: { block: 1, words: LINKED }, plain: { block: 1, words: "for the year's figures." }, red: { block: 2, words: RED } };
          const sel = await run(selectOnPage({ block: 1, words: LINKED }, { block: 2, words: RED }, parts));
          assert.ok(sel && sel.words.startsWith(LINKED) && sel.words.endsWith(RED), at(`the words are selected (${sel?.words})`));
          const img = await picture();
          assert.equal(await run(`getSelection().toString()`), sel.words, at("the words stayed selected while the picture was taken"));
          const scale = img.w / cell.width;
          const plain = census(img, sel.parts.plain, scale, INKS);
          assert.ok(apart(plain.ground, ON_PAPER) <= 3, at(`plain words stand on the blue (${plain.ground}, wanted ${ON_PAPER})`));
          assert.ok(plain.counts.ink > 40, at(`plain words keep the paper's ink (${plain.counts.ink} pixels of it)`));
          const link = census(img, sel.parts.link, scale, INKS);
          assert.ok(apart(link.ground, ON_PAPER) <= 3, at(`the link stands on the blue (${link.ground})`));
          assert.ok(link.counts.link > 40, at(`the link keeps its blue while selected (${link.counts.link} pixels of it)`));
          const red = census(img, sel.parts.red, scale, INKS);
          assert.ok(red.counts.red > 20, at(`the red words keep their red while selected (${red.counts.red} pixels of it)`));
          await run(`(getSelection().removeAllRanges(), true)`);

          // The second line's box, its words selected.
          const line = await run(`(() => { const r = document.querySelector(${Q('[data-block="2"] [data-text]')}).getBoundingClientRect(); return { x: r.left + 12, y: r.top + r.height / 2 }; })()`);
          await page.mouse.click(line.x, line.y);
          await until(`!!document.querySelector(${Q('[data-block="2"] textarea')})`, 10_000);
          const box = await run(`(() => {
            const t = document.querySelector(${Q('[data-block="2"] textarea')});
            t.focus();
            t.setSelectionRange(0, t.value.length);
            const r = t.getBoundingClientRect();
            const row = parseFloat(getComputedStyle(t).lineHeight) || r.height;
            return { x: r.left + 2, y: r.top + 2, w: Math.min(180, r.width - 4), h: Math.min(r.height, row) - 4 };
          })()`);
          const boxed = census(await picture(), box, scale, INKS);
          assert.ok(apart(boxed.ground, ON_BOX) <= 3, at(`in the box the words stand on the blue (${boxed.ground}, wanted ${ON_BOX})`));
          assert.ok(boxed.counts.ink > 40, at(`and keep the paper's ink (${boxed.counts.ink} pixels of it)`));

          seen[`${cell.name}, ${mode}`] = { plain: plain.ground, link: link.ground, boxed: boxed.ground };
          console.log(`# ${at(`page ${plain.ground} · link ${link.ground}, ${link.counts.link} px of its blue · red ${red.counts.red} px · box ${boxed.ground} · pointer ${coarse ? "coarse" : "fine"}`)}`);
        } finally {
          await ctx.close();
        }
      }
    }
    // One blue: the same at both sizes, in Dark and in Light.
    const [first, ...others] = Object.entries(seen);
    for (const [name, o] of others) for (const k of Object.keys(o)) assert.ok(apart(o[k], first[1][k]) <= 2, `${k}: ${name} (${o[k]}) as ${first[0]} (${first[1][k]})`);
  } finally {
    await browser?.close().catch(() => {});
    // The demo is asked to stop (so it stops its hub), and killed if it has not in 5 s.
    if (demo.exitCode === null && demo.signalCode === null) {
      const gone = new Promise((r) => demo.once("exit", r));
      demo.kill("SIGTERM");
      const late = setTimeout(() => demo.kill("SIGKILL"), 5_000);
      await gone;
      clearTimeout(late);
    }
    for (const s of [demo.stdout, demo.stderr]) s?.destroy();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
