// An open ask's controls reached by Tab stop clear of its docked answer bar (#32141, Review 2 Minor 1 of #24394), and
// only where that clearance is wanted (Step 4 of waves/active #36929). Read in a browser, on a real hub:
//
// - a question's own control (an option, a field), not only an Attached row's, scrolled in under the bar: Tab stops it
//   clear; the bar's own controls never scroll the pane (the seeded multi-part ask, "Tighten how changes are reviewed");
// - a file question's chip (its Remove), the part's last control above where the bar docks: Tab stops it clear too
//   (its list scrolls only in a reading page's foot, never here);
// - a file pinned on the ask, and on Notice Focus: a link fully in view in the pinned doc's own scroller takes none of
//   the pane's clearance, and Tab onto it moves neither that box nor the pane; one cut off at the box's foot is just
//   shown (with the old margin put back on it, the same Tab scrolls the box on past it: the check is never vacuous); the
//   pin's own chrome (Expand) still clears the bar; Expanded, nothing in the file takes the clearance;
// - a pinned file's single verdict, answered in the same docked bar: its controls take it too; once answered no bar is
//   docked, and no control takes any.
//
// The questions stand in the ask's first screen, above where the bar docks: a spacer a pane tall at the top of the ask
// (as a long story or blocks above the questions are, #32141's case) brings them below the fold. Chromium at 1440 with a
// mouse and 834 with a finger (the iPad's frame), and WebKit (Playwright) at 834 with a finger, in Ink and Paper. The
// rule itself: ask-attached-polish.test.mjs.
//
//   CHROME=/path/to/chrome [PLAYWRIGHT_DIR=<folder with node_modules/playwright>] [TAB_SHOTS=<dir>] \
//     node --test test/ask-tab-clearance.test.mjs          (needs dist/ and the hub, as browser.mjs does)
//
// Without Playwright the WebKit test is skipped. TAB_SHOTS: a picture of each state as Tab leaves it, in that folder.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoEnv, ephemeralTmpdir, openApp, parseAppPort } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows } from "./deliverables-seed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const TITLE = "Tighten how changes are reviewed";
const SHOTS = process.env.TAB_SHOTS ? resolve(process.env.TAB_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const hubBuilt = (() => {
  try {
    return statSync(HUB).isFile();
  } catch {
    return false;
  }
})();

async function loadPlaywright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  try {
    return dir ? createRequire(join(resolve(dir), "package.json"))("playwright") : await import("playwright");
  } catch {
    return null;
  }
}
const PW = await loadPlaywright();

// ------------------------------------------------------------------------------------------------------------ the seed

/** The world each run reads: the seeded multi-part ask, and asks and a notice of its own, a Markdown file pinned on some. */
function seed(hub) {
  const multi = rows(hub, "ask").find((a) => a.title === TITLE);
  assert.ok(multi, `the seed raises ${J(TITLE)}`);
  const project = madeId(cmd(hub, "project.create", { name: "Tab clearance" }));
  assert.ok(project, "the project");
  const thread = madeId(cmd(hub, "thread.create", { project, title: "Tab clearance: the runbook" }));
  assert.ok(thread, "the thread");
  const raise = (args) => {
    const out = cmd(hub, "ask.raise", args, thread);
    const id = madeId(out) ?? rows(hub, "ask").find((a) => a.title === args.title)?.id;
    assert.ok(id, `${args.title}: ${J(out).slice(0, 400)}`);
    return id;
  };
  // A runbook long enough to scroll in its pin, a link on every step.
  const md = ["# Release runbook", "", ...Array.from({ length: 48 }, (_, i) => `${i + 1}. Step ${i + 1}: check [the step ${i + 1} notes](https://example.com/runbook/step-${i + 1}) before the next one.\n`)].join("\n");
  const deliverable = registerKept(hub, { project, thread, name: "Release runbook.md", mime: "text/markdown", bytes: Buffer.from(md, "utf8") });
  const d = hubRead(hub, "deliverables.get", { deliverable });
  const revision = d?.head?.id ?? d?.deliverable?.head_revision ?? null;
  assert.ok(revision, `the runbook's head: ${J(d).slice(0, 400)}`);
  const pin = (on) => cmd(hub, "deliverable.pin", { ...on, deliverables: [{ deliverable, revision }] });

  const files = raise({
    title: "Send the signed contract",
    context: "The supplier needs the signed contract back before they start the work on Monday.",
    parts: [
      { id: "doc", kind: "file", question: "Upload the signed contract", accept: [".pdf"] },
      { id: "note", kind: "text", question: "Anything the supplier should know?" },
    ],
  });
  const pinned = raise({
    title: "Which day does the runbook go out",
    context: "The runbook is ready. It goes to the on-call team on the day you pick.",
    parts: [{ id: "day", kind: "choice", question: "Which day does it go out?", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }], recommended: "fri" }],
  });
  pin({ ask: pinned });
  const verdict = raise({
    title: "Publish the release runbook",
    context: "The runbook is ready for the on-call team.",
    parts: [{ id: "ok", kind: "approve", action: "Publish the runbook", does: "Shares it with the on-call team.", where: "the on-call space", undo: "Unpublish it" }],
  });
  pin({ ask: verdict });
  const decided = raise({
    title: "Publish last month's runbook",
    context: "Last month's runbook, for the record.",
    parts: [{ id: "ok", kind: "approve", action: "Publish last month's runbook", does: "Shares it with the on-call team.", where: "the on-call space", undo: "Unpublish it" }],
  });
  pin({ ask: decided });
  cmd(hub, "ask.answer", { ask: decided, part: "ok", value: { kind: "yes" } });
  const posted = cmd(hub, "notice.post", { project, thread, text: "The release runbook is ready.", key: "tab-clearance-runbook" }, thread);
  const notice = J(posted).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(hub, "notice").find((n) => n.key === "tab-clearance-runbook")?.id;
  assert.ok(notice, "the notice posted");
  pin({ notice });
  return { multi: { id: multi.id, project: multi.project }, project, files, pinned, verdict, decided, notice };
}

// ----------------------------------------------------------------------------------------------------- in the page

/** Helpers the page scripts share, put on the page once a load. */
const LIB = `(() => {
  if (window.__tcl) return true;
  const R = (e) => e.getBoundingClientRect();
  const frame2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const tabbable = (e) => e.getClientRects().length && !e.disabled && e.tabIndex >= 0 && !e.closest('[inert], [hidden], dialog, [role$=dialog]');
  const CTL = 'a[href], button, input, select, textarea, summary';
  const scrolls = (s) => /auto|scroll/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1;
  /** The nearest box over e that scrolls, short of stop. */
  const scroller = (e, stop) => { let s = e.parentElement; while (s && s !== stop && !scrolls(s)) s = s.parentElement; return s === stop ? null : s; };
  const name = (e) => (e ? e.tagName.toLowerCase() + '.' + String(e.className).split(' ').filter(Boolean).join('.') : null);
  window.__tcl = { R, frame2, tabbable, CTL, scroller, name };
  return true;
})()`;

/**
 * The view's docked bar (the ask's, or Notice Focus's foot) and the pane it scrolls in, marked. A spacer a pane tall at
 * the top of the ask brings what follows below the fold, so the pane can scroll it in under the bar.
 */
const SETUP = `(() => {
  const bar = document.querySelector('.main.akv :is(.akb, .akn-foot)');
  if (!bar) return { bar: false };
  const v = bar.closest('.main.akv');
  const a = bar.closest('.akv-a') ?? bar.parentElement;
  if (!a.querySelector(':scope > [data-tc-spacer]')) {
    const sp = document.createElement('div');
    sp.dataset.tcSpacer = '';
    sp.style.height = v.clientHeight + 'px';
    a.prepend(sp);
  }
  let sc = bar.parentElement;
  while (sc && !(/auto|scroll/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight + 1)) sc = sc.parentElement;
  window.__tc = { bar, sc, v };
  return { bar: true, sticky: getComputedStyle(bar).position === 'sticky', scrolls: !!sc };
})()`;

/**
 * Of the controls Tab reaches in the view, in order, the candidates `pick` names (indices into \`all\`): each is scrolled
 * 8px in under the bar's top, from the top of the pane; the first one the pane can put there is the target, the control
 * before it focused (where it stays).
 */
const cover = (pick) => `(async () => {
  const { R, frame2, tabbable, CTL, name } = window.__tcl;
  const { bar, sc, v } = window.__tc;
  const all = [...v.querySelectorAll(CTL)].filter(tabbable);
  const order = (${pick})(all);
  for (const j of order) {
    if (j < 1) continue;
    sc.scrollTop = 0;
    // The bar is lower while the ask's answers are in view (its chips stand down): put there again once it is still.
    for (let i = 0; i < 4; i++) {
      sc.scrollTop += R(all[j]).top - (R(bar).top + 8);
      await frame2();
      await frame2();
    }
    const t = R(all[j]), b = R(bar);
    if (t.top < b.bottom && t.bottom > b.top) {
      window.__tc.target = all[j];
      window.__tc.prev = all[j - 1];
      window.__tc.before = { pane: sc.scrollTop };
      all[j - 1].focus({ preventScroll: true });
      return { covered: true, what: name(all[j]), from: name(all[j - 1]), inParts: !!all[j].closest('.akv-parts'), margin: getComputedStyle(all[j]).scrollMarginBottom, tried: order.indexOf(j) + 1, of: order.length };
    }
  }
  return { covered: false, of: order.length, tabbable: all.length };
})()`;

// A question's own control: plain (a radio is entered once a group), outside the bar, an Attached row, a box that
// scrolls of its own and a pinned file, with a plain one before it not in the bar. A question's first.
const QUESTION = cover(`(all) => {
  const plain = (e) => !e.matches('input[type=radio]');
  const free = (e) => !e.closest('.akb, .akn-foot, .um-secret-stick > .um-secret-bar, .akl-at, .pz-d, .vpw, .pgr-c, .chg, .akp-file');
  const ids = all.map((_, j) => j).filter((j) => j > 0 && free(all[j]) && plain(all[j]) && plain(all[j - 1]) && !all[j - 1].closest('.akb'));
  return [...ids.filter((j) => all[j].closest('.akv-parts')), ...ids.filter((j) => !all[j].closest('.akv-parts'))];
}`);
// A file question's chip: its Remove (or a sent file's Download).
const CHIP = cover(`(all) => all.map((_, j) => j).filter((j) => all[j].matches('.akfu-l :is(.akfu-x, .akfu-o)'))`);

const AFTER = `(() => {
  const { R, name } = window.__tcl;
  const { bar, target, sc, before } = window.__tc;
  const a = document.activeElement;
  return { reached: a === target, active: name(a), bottom: Math.round(R(target).bottom), barTop: Math.round(R(bar).top), paneMoved: Math.round(sc.scrollTop - before.pane) };
})()`;

/** From the top of the pane, each of the bar's own controls focused (as a Tab into the bar does): the pane stays put. */
const BAR_OWN = `(async () => {
  const { frame2, CTL, name } = window.__tcl;
  const { bar, sc } = window.__tc;
  const own = [...bar.querySelectorAll(CTL)].filter((e) => e.getClientRects().length && !e.disabled);
  const moved = [];
  for (const e of own) {
    sc.scrollTop = 0;
    await frame2();
    e.focus();
    await frame2();
    if (sc.scrollTop > 1) moved.push({ what: name(e), scrollTop: Math.round(sc.scrollTop) });
  }
  document.activeElement?.blur?.();
  return { own: own.length, moved };
})()`;

/**
 * The pinned file: its top 16px under the pane's top; in its doc's own scroller, a link put 40px or more above that box's
 * foot, the box with room to scroll on below it, and above the bar. The link before it focused (where it stays).
 */
const PIN = `(async () => {
  const { R, frame2, tabbable, CTL, scroller, name } = window.__tcl;
  const { bar, sc, v } = window.__tc;
  const file = v.querySelector('.akp-file');
  if (!file) return { ok: false, why: 'no pinned file' };
  const links = [...file.querySelectorAll('a[href]')].filter((e) => e.getClientRects().length);
  if (links.length < 3) return { ok: false, why: 'too few links in the pin', links: links.length, html: file.innerHTML.slice(0, 300) };
  const box = scroller(links[0], file);
  if (!box) return { ok: false, why: 'the doc does not scroll in its pin', file: name(file) };
  sc.scrollTop += R(file).top - (R(sc).top + 16);
  await frame2();
  const all = [...v.querySelectorAll(CTL)].filter(tabbable);
  for (const L of links.slice(1)) {
    box.scrollTop = 0;
    await frame2();
    box.scrollTop += R(L).bottom - (R(box).bottom - 60);
    await frame2();
    const l = R(L), b = R(box);
    const room = box.scrollHeight - box.clientHeight - box.scrollTop;
    if (l.top >= b.top && l.bottom <= b.bottom - 40 && l.bottom <= R(bar).top && room > 160) {
      const j = all.indexOf(L);
      if (j < 1) continue;
      window.__tc.target = L;
      window.__tc.prev = all[j - 1];
      window.__tc.box = box;
      window.__tc.before = { pane: sc.scrollTop, box: box.scrollTop };
      all[j - 1].focus({ preventScroll: true });
      return { ok: true, box: name(box), placement: file.dataset.placement, margin: getComputedStyle(L).scrollMarginBottom, gap: Math.round(b.bottom - l.bottom), room: Math.round(room), from: name(all[j - 1]) };
    }
  }
  return { ok: false, why: 'no link could be put low in the box above the bar', box: name(box), boxH: box.clientHeight, barTop: Math.round(R(bar).top), fileBottom: Math.round(R(file).bottom) };
})()`;

const PIN_AFTER = `(() => {
  const { name } = window.__tcl;
  const { target, box, sc, before } = window.__tc;
  return { reached: document.activeElement === target, active: name(document.activeElement), margin: getComputedStyle(target).scrollMarginBottom, boxMoved: Math.round(box.scrollTop - before.box), paneMoved: Math.round(sc.scrollTop - before.pane) };
})()`;

/**
 * In the same box, a link cut off at its foot (its top 8px above the box's bottom edge), the box with room to scroll on:
 * Tab onto it scrolls the box just to show it; with the old 200px margin on the link, the same Tab scrolls the box on
 * past it (what the reviewer saw: a Tab through the doc's links shoving each one up the box). The link before focused.
 */
const PIN_CUT = `(async () => {
  const { R, frame2, tabbable, CTL } = window.__tcl;
  const { v, box, sc } = window.__tc;
  const file = v.querySelector('.akp-file');
  const links = [...file.querySelectorAll('a[href]')].filter((e) => e.getClientRects().length);
  const all = [...v.querySelectorAll(CTL)].filter(tabbable);
  for (const L of links.slice(2)) {
    box.scrollTop = 0;
    await frame2();
    box.scrollTop += R(L).top - (R(box).bottom - 8);
    await frame2();
    const l = R(L), b = R(box);
    const room = box.scrollHeight - box.clientHeight - box.scrollTop;
    const j = all.indexOf(L);
    if (j > 0 && l.top < b.bottom && l.bottom > b.bottom && room > 260) {
      window.__tc.target = L;
      window.__tc.prev = all[j - 1];
      window.__tc.before = { pane: sc.scrollTop, box: box.scrollTop };
      all[j - 1].focus({ preventScroll: true });
      return { ok: true, margin: getComputedStyle(L).scrollMarginBottom, room: Math.round(room) };
    }
  }
  return { ok: false, why: 'no link could be cut off at the box foot with room below', boxH: box.clientHeight, links: links.length };
})()`;

const CUT_AFTER = `(() => {
  const { R } = window.__tcl;
  const { target, box, sc, before } = window.__tc;
  const l = R(target), b = R(box);
  return { reached: document.activeElement === target, shown: l.top >= b.top - 1 && l.bottom <= b.bottom + 1, gap: Math.round(b.bottom - l.bottom), boxMoved: Math.round(box.scrollTop - before.box), paneMoved: Math.round(sc.scrollTop - before.pane) };
})()`;

/** Where it was, the control before focused again: for a second Tab from the same place. */
const REWIND = `(async () => {
  const { target, prev, box, sc, before } = window.__tc;
  target.blur();
  sc.scrollTop = before.pane;
  if (box) box.scrollTop = before.box;
  await window.__tcl.frame2();
  prev.focus({ preventScroll: true });
  return document.activeElement === prev;
})()`;

/** The old margin on the pinned doc's links (the rule before this fix): the same Tab then scrolls the box. */
const OLD_MARGIN = (on) => `(() => {
  document.getElementById('tc-old')?.remove();
  if (${on}) { const s = document.createElement('style'); s.id = 'tc-old'; s.textContent = '.main.akv .akp-file a[href]{scroll-margin-bottom:200px !important}'; document.head.append(s); }
  return true;
})()`;

/** The pin's own chrome around its scrollers (Expand): still the pane's clearance. */
const PIN_CHROME = `(() => {
  const e = document.querySelector('.main.akv .akp-file .dlv-expand');
  return e ? { margin: getComputedStyle(e).scrollMarginBottom } : null;
})()`;

/** Expanded (fixed over the window): every control of the file, none of the clearance. */
const EXPANDED = `(() => {
  const f = document.querySelector('.main.akv .akp-file:is([data-placement="fullpage"], [data-placement="compare"])');
  if (!f) return null;
  const { CTL, name } = window.__tcl;
  const c = [...f.querySelectorAll(CTL)].filter((e) => e.getClientRects().length);
  return { placement: f.dataset.placement, controls: c.length, taking: c.filter((e) => getComputedStyle(e).scrollMarginBottom !== '0px').map((e) => [name(e), getComputedStyle(e).scrollMarginBottom]).slice(0, 8) };
})()`;

/** No docked bar: no control in the view takes any clearance. */
const NO_BAR = `(() => {
  const v = document.querySelector('.main.akv');
  const { CTL, tabbable, name } = window.__tcl;
  const c = [...v.querySelectorAll(CTL)].filter(tabbable);
  return { bar: !!v.querySelector('.akb, .akn-foot, .um-secret-stick > .um-secret-bar'), controls: c.length, taking: c.filter((e) => getComputedStyle(e).scrollMarginBottom !== '0px').map((e) => [name(e), getComputedStyle(e).scrollMarginBottom]).slice(0, 8) };
})()`;

/** A PDF picked in the file question's own picker: it goes up through the app's upload, and its chip shows. */
const PICK_PDF = `(() => {
  const i = document.querySelector('.main.akv [data-part="doc"] .akfu input[type=file]');
  if (!i) return false;
  const d = new DataTransfer();
  d.items.add(new File(['%PDF-1.4\\n%signed\\n'], 'signed-contract.pdf', { type: 'application/pdf' }));
  i.files = d.files;
  i.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

// --------------------------------------------------------------------------------------------------- the browsers

/** Chromium over its debugging protocol (browser.mjs), at a frame, with a mouse or a finger. */
async function chromium(t, { width, height, finger }) {
  const app = await openApp({ width, height, hover: !finger, signal: t.signal });
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  }
  return {
    engine: "chromium",
    hub: app.hub,
    port: app.port,
    run: app.run,
    until: app.until,
    goto: (url) => app.send("Page.navigate", { url }),
    tab: async () => {
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await sleep(250);
    },
    // Safari moves to links on Option-Tab only; Chromium's Tab reaches them.
    linkTab: null,
    shot: (path) => app.shot(path),
    close: () => app.close(),
  };
}

/** The demo (a real hub, a stand-in node, the built app) on a folder of its own, as openApp starts it, with no browser. */
async function startDemo() {
  const tmp = ephemeralTmpdir();
  const dir = mkdtempSync(join(tmp, "pill-tab-clearance-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0"], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 120s: ${log.slice(-3000)}`)), 120_000);
    demo.stdout.on("data", (d) => {
      log += d;
      const p = parseAppPort(log);
      if (p) clearTimeout(t), res(p);
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  return {
    port,
    hub: join(dir, "hub"),
    stop: async () => {
      demo.kill("SIGTERM");
      await sleep(500);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/** WebKit (Playwright), Safari's engine, at the iPad's frame with a finger. */
async function webkit({ width, height }) {
  const demo = await startDemo();
  let browser;
  try {
    browser = await PW.webkit.launch();
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: IPAD_UA });
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    const run = (expr) => page.evaluate(expr);
    return {
      engine: "webkit",
      hub: demo.hub,
      port: demo.port,
      run,
      until: async (expr, ms = 10_000) => {
        const end = Date.now() + ms;
        for (;;) {
          const v = await run(expr).catch(() => null);
          if (v) return v;
          if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 240)}`);
          await sleep(80);
        }
      },
      goto: (url) => page.goto(url),
      tab: async () => {
        await page.keyboard.press("Tab");
        await sleep(250);
      },
      linkTab: async () => {
        await page.keyboard.press("Alt+Tab");
        await sleep(250);
      },
      shot: (path) => page.screenshot({ path, animations: "disabled" }),
      close: async () => {
        await browser.close().catch(() => {});
        await demo.stop();
      },
    };
  } catch (e) {
    await browser?.close().catch(() => {});
    await demo.stop();
    throw e;
  }
}

// --------------------------------------------------------------------------------------------------------- the runs

async function drive(b, { width, finger }) {
  const s = seed(b.hub);
  let n = 0;
  const shoot = async (mode, what) => {
    if (!SHOTS) return;
    await sleep(200);
    await b.shot(join(SHOTS, `${b.engine}-${width}${finger ? "-finger" : ""}-${mode}-${what}.png`));
  };
  /** The app at `hash` in `mode`, loaded afresh, its fonts in. */
  const open = async (mode, hash, ready) => {
    await b.goto(`http://127.0.0.1:${b.port}/?mode=${mode}&tc=${++n}#${hash}`);
    await b.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
    await b.until(ready, 30_000);
    await b.run(`document.fonts.ready.then(() => true)`);
    await sleep(400);
    await b.run(LIB);
  };
  /**
   * Tab from the control before the target. Safari's Tab passes over links (and, with Full Keyboard Access off, buttons)
   * that Option-Tab reaches: on WebKit a Tab that misses is taken back and Option-Tab pressed instead. Says which.
   */
  const keys = [];
  const tabOnto = async (tag) => {
    await b.tab();
    if (!b.linkTab || (await b.run(`document.activeElement === window.__tc.target`))) return void keys.push(`${tag}: Tab`);
    assert.ok(await b.run(REWIND), `${tag}: back on the control before`);
    await b.linkTab();
    keys.push(`${tag}: Option-Tab`);
  };

  for (const mode of ["ink", "paper"]) {
    const tag = `${b.engine} ${width}${finger ? " finger" : ""} ${mode}`;
    const docked = async (what) => {
      const st = await b.run(SETUP);
      assert.deepEqual(st, { bar: true, sticky: true, scrolls: true }, `${tag} ${what}: the bar is docked over a view that scrolls`);
    };

    // 1. A question's own control, and the bar's own controls.
    await open(mode, `/p/${s.multi.project}/inbox/${s.multi.id}`, `!!document.querySelector(${J(`.main.akv[data-ask="${s.multi.id}"] .akb`)})`);
    await docked("question");
    const q = await b.run(QUESTION);
    assert.ok(q.covered && q.inParts, `${tag}: a question's own control scrolled in under the bar: ${J(q)}`);
    assert.ok(parseFloat(q.margin) >= 200, `${tag}: it takes the bar's clearance: ${J(q)}`);
    await tabOnto(`${tag} question`);
    const qa = await b.run(AFTER);
    assert.ok(qa.reached, `${tag}: Tab lands on it: ${J({ q, qa })}`);
    assert.ok(qa.bottom <= qa.barTop, `${tag}: and stops clear of the bar: ${J({ q, qa })}`);
    await shoot(mode, "question");
    const own = await b.run(BAR_OWN);
    assert.ok(own.own > 0, `${tag}: the bar has controls of its own`);
    assert.deepEqual(own.moved, [], `${tag}: none of the bar's own controls scrolls the pane: ${J(own)}`);

    // 2. A file question's chip.
    await open(mode, `/p/${s.project}/inbox/${s.files}`, `!!document.querySelector(${J(`.main.akv[data-ask="${s.files}"] .akb`)}) && !!document.querySelector('.main.akv [data-part="doc"] .akfu input[type=file]')`);
    if (!(await b.run(`!!document.querySelector('.main.akv .akfu-l .akfu-x')`))) {
      assert.ok(await b.run(PICK_PDF), `${tag}: the picker takes a file`);
      await b.until(`!!document.querySelector('.main.akv .akfu-l .akfu-f[data-state="done"] .akfu-x')`, 20_000);
      await sleep(300);
    }
    await docked("chip");
    const c = await b.run(CHIP);
    assert.ok(c.covered, `${tag}: a file question's chip scrolled in under the bar: ${J(c)}`);
    assert.ok(parseFloat(c.margin) >= 200, `${tag}: the chip takes the bar's clearance: ${J(c)}`);
    await tabOnto(`${tag} chip`);
    const ca = await b.run(AFTER);
    assert.ok(ca.reached, `${tag}: Tab lands on the chip's Remove: ${J({ c, ca })}`);
    assert.ok(ca.bottom <= ca.barTop, `${tag}: and stops clear of the bar: ${J({ c, ca })}`);
    await shoot(mode, "file-chip");

    // 3. A file pinned on the ask, and on Notice Focus.
    for (const [what, hash, ready] of [
      ["pin-ask", `/p/${s.project}/inbox/${s.pinned}`, `!!document.querySelector(${J(`.main.akv[data-ask="${s.pinned}"] .akb`)}) && !!document.querySelector('.main.akv .akp-file a[href]')`],
      ["pin-notice", `/p/${s.project}/inbox/notice/${s.notice}`, `!!document.querySelector(${J(`.main.akv.akn-focus[data-notice="${s.notice}"] .akn-foot`)}) && !!document.querySelector('.main.akv .akp-file a[href]')`],
    ]) {
      await open(mode, hash, ready);
      await docked(what);
      const chrome = await b.run(PIN_CHROME);
      assert.ok(chrome && parseFloat(chrome.margin) >= 200, `${tag} ${what}: the pin's own Expand still clears the bar: ${J(chrome)}`);
      const p = await b.run(PIN);
      assert.ok(p.ok, `${tag} ${what}: a link low in the pinned doc's own box, above the bar: ${J(p)}`);
      assert.equal(p.margin, "0px", `${tag} ${what}: a link in the pinned doc takes none of the pane's clearance: ${J(p)}`);
      await tabOnto(`${tag} ${what}`);
      const pa = await b.run(PIN_AFTER);
      assert.ok(pa.reached, `${tag} ${what}: Tab lands on the link: ${J({ p, pa })}`);
      assert.equal(pa.boxMoved, 0, `${tag} ${what}: the pinned doc's box stays put: ${J({ p, pa })}`);
      assert.equal(pa.paneMoved, 0, `${tag} ${what}: and so does the pane: ${J({ p, pa })}`);
      await shoot(mode, what);
      // A link cut off at the box's foot: Tab shows it, no further; with the old margin, the same Tab shoves it up the
      // box by the margin (so this check can fail). Browsers scroll for focus only what is not wholly in view, so the
      // fully visible link above stays put either way: this is where the margin showed.
      const cut = await b.run(PIN_CUT);
      assert.ok(cut.ok && cut.margin === "0px", `${tag} ${what}: a link cut off at the pinned doc's foot, no clearance on it: ${J(cut)}`);
      await tabOnto(`${tag} ${what} cut`);
      const now = await b.run(CUT_AFTER);
      assert.ok(now.reached && now.shown, `${tag} ${what}: Tab onto the cut-off link shows it: ${J(now)}`);
      assert.equal(now.paneMoved, 0, `${tag} ${what}: the pane stays put: ${J(now)}`);
      await b.run(OLD_MARGIN(true));
      assert.ok(await b.run(REWIND), `${tag} ${what}: back on the link before`);
      await tabOnto(`${tag} ${what} cut (old margin)`);
      const old = await b.run(CUT_AFTER);
      await b.run(OLD_MARGIN(false));
      assert.ok(old.reached && old.boxMoved - now.boxMoved >= 80, `${tag} ${what}: with the old 200px margin the same Tab scrolls the box on past the link (the check can fail): ${J({ now, old })}`);
      console.log(`${tag} ${what}: cut-off link, box scrolled ${now.boxMoved}px (gap ${now.gap}px); with the old margin ${old.boxMoved}px (gap ${old.gap}px)`);
      // Expanded: fixed over the window, nothing in it takes the clearance.
      await b.run(`(document.activeElement?.blur?.(), document.querySelector('.main.akv .akp-file .dlv-expand').click(), true)`);
      await b.until(`!!document.querySelector('.main.akv .akp-file:is([data-placement="fullpage"], [data-placement="compare"])')`, 15_000);
      await sleep(300);
      const ex = await b.run(EXPANDED);
      assert.ok(ex && ex.controls > 0, `${tag} ${what}: Expanded has controls: ${J(ex)}`);
      assert.deepEqual(ex.taking, [], `${tag} ${what}: Expanded, no control takes the pane's clearance: ${J(ex)}`);
    }

    // 4. A pinned file's single verdict: its answers in the docked bar, its controls clear of it.
    const pane = `.main.akv[data-ask="${s.verdict}"]`;
    await open(mode, `/p/${s.project}/inbox/${s.verdict}`, `!!document.querySelector(${J(`${pane} .akp-file`)}) && !!document.querySelector(${J(`${pane} .akb .akp-answers button`)})`);
    await sleep(300);
    const vb = await b.run(NO_BAR);
    assert.ok(vb.bar && vb.taking.length > 0, `${tag}: a pinned file's single verdict in the docked bar: ${J(vb)}`);

    // 5. No docked bar (that ask's twin, answered): nothing takes the clearance.
    await open(mode, `/p/${s.project}/inbox/${s.decided}`, `!!document.querySelector(${J(`.main.akv[data-ask="${s.decided}"] .akp-file`)})`);
    await sleep(300);
    const nb = await b.run(NO_BAR);
    assert.equal(nb.bar, false, `${tag}: an answered ask docks no bar: ${J(nb)}`);
    assert.ok(nb.controls > 0, `${tag}: the ask has controls: ${J(nb)}`);
    assert.deepEqual(nb.taking, [], `${tag}: with no bar docked, no control reserves room for one: ${J(nb)}`);
    await shoot(mode, "no-bar");
  }
  console.log(`keys (${b.engine} ${width}): ${keys.join("; ")}`);
}

for (const [width, height, finger] of [[1440, 900, false], [834, 1194, true]]) {
  test(`Chromium at ${width}${finger ? " (a finger)" : ""}, Ink and Paper: Tab clears the docked bar for a question's control and a file chip, never inside a pinned file's own box, never with no bar`, { timeout: 300_000, skip: process.env.CHROME && hubBuilt ? false : "needs CHROME and a built pill-hub" }, async (t) => {
    const b = await chromium(t, { width, height, finger });
    try {
      await drive(b, { width, finger });
    } finally {
      await b.close();
    }
  });
}

test("WebKit (Safari's engine) at 834 (a finger, the iPad's frame), Ink and Paper: the same", { timeout: 360_000, skip: PW && hubBuilt ? false : "needs Playwright (PLAYWRIGHT_DIR) and a built pill-hub" }, async () => {
  const b = await webkit({ width: 834, height: 1194 });
  try {
    const coarse = await (async () => {
      await b.goto(`http://127.0.0.1:${b.port}/?mode=ink`);
      await b.until(`typeof __pill !== 'undefined'`, 30_000);
      return b.run(`({ coarse: matchMedia('(pointer: coarse)').matches, iw: innerWidth })`);
    })();
    assert.deepEqual(coarse, { coarse: true, iw: 834 }, "WebKit at the iPad's frame with a coarse pointer");
    await drive(b, { width: 834, finger: true });
  } finally {
    await b.close();
  }
});
