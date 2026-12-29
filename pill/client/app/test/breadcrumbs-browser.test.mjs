// The breadcrumbs in the running app, a real Chrome on the demo's hub (wiki ux/structured-breadcrumbs, "acceptance"):
// - a helper five deep: every thread above is two presses away at most, on a desktop and a phone, and Back after a climb
//   never returns into what was left; the header keeps its height as the names of those above arrive;
// - a run in a run; an ask from the Inbox, from its thread, cold, and after a reload; an ask raised in a discussion of an ask;
// - a file expanded in an ask: the ask is one press (the same mount), the thread and the project two; with unsaved work its
//   save steps run once, and a no leaves everything as it was;
// - a pop-out's trail starts at its first screen; a split's second pane opens the threads above in that pane;
// - a top-level discussion beside the sidebar draws no trail; a crumb pressed with a key held is the browser's link;
// - the keyboard stands on the landed screen's title.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { keysDown, keysUp } from "./cite-popover-lib.mjs";
import { TITLES, passOn, seedBreadcrumbs } from "./breadcrumbs-seed.mjs";
import { cmd, hubRead, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIVE = { skip: !process.env.CHROME && "CHROME is not set", timeout: 900_000 };

/** The trail drawn in the pane, root first, and the title after it. */
const TRAIL = (nav = "nav.u-cr") => `[...document.querySelectorAll(${J(nav)})].filter((e) => e.getClientRects().length).map((e) => [...e.querySelectorAll(".u-cr-it")].map((li) => li.querySelector(".u-cr-l")?.textContent ?? "\u2026"))[0] ?? null`;

/** The app on a screen of `width` by `height`, with what every step here needs. */
async function open(t, { width = 1440, height = 900, finger = false } = {}) {
  const app = await openApp({ width, height, hover: !finger, signal: t.signal });
  const s = seedBreadcrumbs(app.hub);
  s.name = rows(app.hub, "project").find((p) => p.id === s.project).name;
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
  }
  const say = (what) => (e) => assert.fail(`${what}: ${String(e?.message ?? e).slice(0, 300)}`);
  const at = () => app.run("location.hash");
  const trail = (nav) => app.run(TRAIL(nav));
  const go = (project, screen, opts) => app.run(`(__pill.go(${J({ project, screen })}${opts ? `, ${J(opts)}` : ""}), true)`);
  const until = (expr, what, ms = 15_000) => app.until(expr, ms).catch(async (e) => say(`${what} (at ${await at()}, trail ${J(await trail())}, keyboard on ${await app.run(`document.activeElement?.outerHTML.slice(0, 120) ?? null`)})`)(e));
  const trailIs = async (want, what) => (await until(`JSON.stringify(${TRAIL()}) === ${J(J(want))}`, what), assert.deepEqual(await trail(), want, what));
  const crumb = (label, nav = "nav.u-cr") => app.run(`(() => { const a = [...document.querySelectorAll(${J(`${nav} .u-cr-a`)})].find((e) => e.getClientRects().length && e.querySelector(".u-cr-l")?.textContent === ${J(label)}); if (!a) throw new Error("no crumb " + ${J(label)}); a.focus(); a.click(); return true; })()`);
  /** By the full path: `…`, then its row. */
  const path = async (label) => {
    await app.run(`([...document.querySelectorAll("nav.u-cr .u-cr-more")].find((e) => e.getClientRects().length).click(), true)`);
    const row = `[...document.querySelectorAll(".u-cr-menu [role=menuitem]")].find((e) => e.textContent.trim() === ${J(label)})`;
    await until(`!!${row}`, `the full path has ${label}`);
    await app.run(`(${row}.click(), true)`);
  };
  /** The one title said to be the page the reader is on: its words, as `sel` finds it. */
  const current = (sel, words, what) => until(`(() => { const all = [...document.querySelectorAll("[aria-current=page]")].filter((e) => e.matches("h1, h2, .u-cr-leaf *") && e.getClientRects().length && !e.closest("[inert]")); return all.length === 1 && all[0].matches(${J(sel)}) && all[0].textContent.trim() === ${J(words)}; })()`, `${what}: its title is the current page`);
  const thread = async (id, title) => (await go(s.project, { kind: "thread", id }), await until(`document.querySelector(".th #th-title")?.textContent.trim() === ${J(title)}`, title));
  const cold = async (hash, query = "") => {
    const origin = await app.run("location.origin");
    await app.send("Page.navigate", { url: "about:blank" });
    await app.send("Page.navigate", { url: `${origin}/${query}${hash}` });
    await until(`typeof __pill !== "undefined" && !!document.querySelector(".app.r27") && location.hash === ${J(hash)}`, `cold at ${hash}`, 60_000);
  };
  const back = () => app.run("(__pillRoute.back(), true)");
  const T = (i) => `#/p/${s.project}/t/${s.threads[i]}`;
  return { app, s, at, trail, go, until, trailIs, crumb, path, thread, cold, back, current, T };
}

test("live, a desktop: threads, runs, asks and files, each a press or two from any screen above", LIVE, async (t) => {
  const { app, s, at, trail, go, until, trailIs, crumb, path, thread, cold, back, current, T } = await open(t);
  /** The wiki's own name in its bar: its words, and whether they are drawn whole. */
  const wikiName = () => app.run(`(() => { const h = document.querySelector(".wk .wk-barl h1"); return { words: h.firstChild.textContent.trim(), whole: h.scrollWidth <= h.clientWidth + 1 && h.getBoundingClientRect().width > 20 }; })()`);
  try {
    await t.test("a top-level discussion beside the sidebar draws no trail, and its header has no mark of one", async () => {
      await go(s.project, { kind: "none" });
      await thread(s.threads[0], TITLES[0]);
      assert.equal(await trail(), null);
      assert.equal(await app.run(`document.querySelectorAll("[data-trail]").length`), 0);
      assert.equal(await app.run(`document.querySelectorAll(":is(h1, h2)[aria-current]").length`), 0, "nor a title said to be current");
    });

    await t.test("a helper five deep: the project and the parent named, the rest in the full path; each climbs, the keyboard on its title", async () => {
      const want = [s.name, "\u2026", TITLES[2], TITLES[3]];
      await cold(T(4));
      await trailIs(want, "five deep, cold");
      await current("#th-title", TITLES[4], "a helper");
      // Renaming puts a field in the name's place, and the name again: it stays the current page.
      await app.run(`(document.querySelector(".th-title-btn").click(), true)`);
      await until(`!!document.querySelector("#th-title input, #th-title textarea")`, "the name's field");
      assert.equal(await app.run(`document.querySelector("#th-title").getAttribute("aria-current")`), "page", "while it is renamed");
      for (const [how, i] of [[() => crumb(TITLES[3]), 3], [() => crumb(TITLES[2]), 2], [() => path(TITLES[1]), 1], [() => path(TITLES[0]), 0]]) {
        await cold(T(4));
        await trailIs(want, "five deep");
        await how();
        await until(`location.hash === ${J(T(i))} && document.querySelector(".th #th-title")?.textContent.trim() === ${J(TITLES[i])}`, `up to ${TITLES[i]}`);
        // A discussion with nothing in it yet gives its words the keyboard, however it is opened; the rest have none to write in.
        await until(`document.activeElement === document.querySelector(${J(i ? "#th-title" : ".th #msg")})`, `the keyboard in ${TITLES[i]}`);
      }
      await cold(T(4));
      await crumb(s.name);
      await until(`location.hash === ${J(`#/p/${s.project}/`)}`, "the project");
    });

    await t.test("Back after a climb never returns into what was climbed out of", async () => {
      await go(s.project, { kind: "queue" });
      for (const i of [0, 1, 2]) await thread(s.threads[i], TITLES[i]);
      await crumb(TITLES[0]);
      await until(`location.hash === ${J(T(0))}`, "up two");
      await sleep(300);
      await back();
      await until(`location.hash === ${J(`#/p/${s.project}/queue`)}`, "Back goes past the climb");
    });

    await t.test("the header keeps its height as the names above arrive, and says no id meanwhile", async () => {
      const origin = await app.run("location.origin");
      const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => { const seen = (window.__heads = []); const look = () => { const h = document.querySelector(".th > .thh"); const n = h?.querySelector("nav.u-cr"); if (n) { const v = [Math.round(h.getBoundingClientRect().height * 10) / 10, n.textContent]; if (JSON.stringify(seen.at(-1)) !== JSON.stringify(v)) seen.push(v); } requestAnimationFrame(look); }; requestAnimationFrame(look); })()`,
      });
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `${origin}/${T(4)}` });
      await until(`typeof __pill !== "undefined" && !!document.querySelector("nav.u-cr")`, "drawn", 60_000);
      await trailIs([s.name, "\u2026", TITLES[2], TITLES[3]], "named");
      await sleep(800);
      const seen = await app.run("__heads");
      await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
      assert.equal(new Set(seen.map(([h]) => h)).size, 1, `one height: ${J(seen)}`);
      assert.ok(seen.every(([, words]) => !/\b[a-z]{3}_[0-9A-Z]{8}/.test(words)), `no id: ${J(seen)}`);
    });

    await t.test("a run in a run: each run above by its task, then the thread", async () => {
      const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Check the trace", harness: "claude-code" }).answer`);
      const id = made.output.row.id;
      cmd(app.hub, "thread.send", { thread: id, text: "show me run times" });
      await go(null, { kind: "thread", id });
      await until(`!!document.querySelector(".th .msgs") && /Agent|Check the times/.test(document.querySelector(".th .msgs").textContent)`, "the turn told", 60_000);
      await go(null, { kind: "thread", id, run: "run_rt2" });
      await until(`!!document.querySelector("#th-run-title")`, "the nested run", 30_000);
      await trailIs(["Home", "Check the trace", "Check the times"], "a run in a run");
      assert.equal(await app.run(`document.querySelector("#th-run-title").getAttribute("aria-current")`), "page");
      await crumb("Check the times");
      await until(`location.hash.endsWith("/in/run_rt1")`, "the run above");
      await trailIs(["Home", "Check the trace"], "the run above's own");
    });

    await t.test("an ask: from the Inbox, from the helper that raised it and after a reload, and cold", async () => {
      // The reading column has the room for the project, the full path and its thread.
      const up = [s.name, "\u2026", TITLES[4]];
      // Beside its list an ask has no trail: it closes.
      await go(s.project, { kind: "needs" });
      await go(s.project, { kind: "needs", ask: s.ask });
      await until(`!!document.querySelector('.main.akv[data-ask="${s.ask}"] .akv-t')`, "the ask");
      assert.ok(await app.run(`!!document.querySelector(".main.akv .akv-x") || !!document.querySelector(".main.akv nav.u-cr")`), "a way out is drawn");
      await thread(s.deep, TITLES[4]);
      await go(s.project, { kind: "needs", ask: s.ask });
      await trailIs(up, "from its thread");
      assert.ok(!(await app.run(`document.querySelector(".akv-from")?.textContent ?? ""`)).includes(TITLES[4]), "the line under the title says it no second time");
      const here = await at();
      await app.send("Page.reload", {});
      await sleep(800);
      await until(`typeof __pill !== "undefined" && location.hash === ${J(here)} && !!document.querySelector(".akv")`, "reloaded", 60_000);
      await trailIs(up, "after a reload");
      await current(".akv-t", "Visual sign-off: the new headers", "an ask in the full column");
      await crumb(TITLES[4]);
      await until(`location.hash === ${J(T(4))}`, "its thread, one press");
      await cold(here);
      await until(`!!document.querySelector(".akv .akv-t")`, "cold");
      const last = await trail();
      assert.ok(last === null || last.at(-1) === "Inbox", `cold: the Inbox, or its list beside it: ${J(last)}`);
    });

    await t.test("an ask raised in a discussion of an ask: Inbox, Ask A, the discussion", async () => {
      const A = "Visual sign-off: the new headers";
      await go(null, { kind: "usage" });
      await go(null, { kind: "needs" });
      await go(s.project, { kind: "needs", ask: s.ask });
      await until(`!!document.querySelector('.main.akv[data-ask="${s.ask}"]')`, "Ask A");
      // The page may still hold this discussion's row cut to what a list draws, which leaves out the ask it is about: then the trail does not guess one.
      await app.run(`(window.__whole = __pill.the().keepThreadWhole(${J(s.discussion)}), true)`);
      await until(`__pill.the().threadWhole(${J(s.discussion)}) === true`, "the discussion's row, whole");
      await go(s.project, { kind: "thread", id: s.discussion });
      await until(`document.querySelector(".th #th-title")?.textContent.trim() === "Go over the sign-off"`, "the discussion");
      await until(`(${TRAIL()} ?? []).at(-1) === ${J(A)}`, "the discussion stands under Ask A");
      await go(s.project, { kind: "needs", ask: s.nested });
      await trailIs(["Inbox", "\u2026", "Go over the sign-off"], "Ask B under the discussion");
      await path(A);
      await until(`location.hash.endsWith(${J(s.ask)})`, "Ask A, in the full path");
    });

    const FILE = `.akp-file[data-placement="fullpage"]`;
    const expand = async (ask = s.ask) => {
      await thread(s.deep, TITLES[4]);
      await go(s.project, { kind: "needs", ask });
      await until(`!!document.querySelector(".akpin .dlv-expand") && !!document.querySelector('.akpin .dlv-grid td[data-cell="1:1"]')`, "the pinned file", 30_000);
      await app.run(`(document.querySelector(".akpin section.dlv").__mount = 1, document.querySelector(".akpin .dlv-expand").click(), true)`);
      await until(`!!document.querySelector(${J(`${FILE} nav.u-cr`)})`, "expanded");
    };
    await t.test("a file expanded in an ask of a helper's: one press to the ask, the same mount; the thread and the project within two", async () => {
      await expand();
      assert.deepEqual(await trail(`${FILE} nav.u-cr`), ["\u2026", "Visual sign-off: the new headers"]);
      assert.deepEqual(await app.run(`[...document.querySelectorAll(${J(`${FILE} [aria-current=page]`)})].map((e) => e.className)`), ["dlv-title"], "the file's own name is the current page");
      await crumb("Visual sign-off: the new headers", `${FILE} nav.u-cr`);
      await until(`!document.querySelector(${J(FILE)}) && location.hash.endsWith(${J(s.ask)})`, "the ask");
      assert.equal(await app.run(`document.querySelector(".akpin section.dlv")?.__mount ?? null`), 1, "nothing is mounted again");
      for (const [label, want] of [[TITLES[4], T(4)], [s.name, `#/p/${s.project}/`]]) {
        await expand();
        await path(label);
        await until(`location.hash === ${J(want)} && !document.querySelector(${J(FILE)})`, label);
      }
    });

    await t.test("with unsaved work a crumb above the ask runs the save steps, once, then leaves", async () => {
      await expand();
      const INPUT = `${FILE} .dlv-formula input[aria-label="Cell contents"]`;
      const revisions = () => hubRead(app.hub, "deliverables.revisions", { deliverable: s.deliverable }).revisions.length;
      const before = revisions();
      const p = await app.run(`(() => { const r = document.querySelector(${J(`${FILE} .dlv-grid td[data-cell="1:1"]`)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...p, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
      await until(`(() => { const i = document.querySelector(${J(INPUT)}); return !!i && !i.disabled && i.value.trim() !== ""; })()`, "the cell");
      await app.run(`(document.querySelector(${J(INPUT)}).focus(), document.querySelector(${J(INPUT)}).select(), true)`);
      await app.send("Input.insertText", { text: "54321" });
      for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await path(s.name);
      await until(`location.hash === ${J(`#/p/${s.project}/`)} && !document.querySelector(${J(FILE)})`, "left for the project", 30_000);
      await sleep(400);
      assert.equal(revisions(), before + 1, "saved once");
      assert.equal(await app.run(`document.querySelectorAll('[role="alertdialog"], .dlo').length`), 0);
    });

    await t.test("a save that fails and a no to dropping the edits: the file stays Expanded with them, the address too; pressed again, saved once and left", async () => {
      // Its own workbook: the first ask's stands on a revision an edit has since followed, which is only to read.
      const own = seedDeliverables(app.hub, { in: s.deep, proposal: false, name: "Board pack.xlsx", askTitle: "Sign off the board pack" });
      passOn(app.hub, own.ask);
      await expand(own.ask);
      const INPUT = `${FILE} .dlv-formula input[aria-label="Cell contents"]`;
      const CELL = `${FILE} .dlv-grid td[data-cell="1:1"]`;
      const revisions = () => hubRead(app.hub, "deliverables.revisions", { deliverable: own.deliverable }).revisions.length;
      const before = revisions();
      // The hub refuses every save while `fail`; the app then asks (`confirm`), and the member keeps the edits.
      await app.run(`(() => { const pill = __pill.the(), send = pill.send.bind(pill), g = (window.__save = { fail: true, failed: 0, asked: 0 }); pill.send = (name, ...rest) => (name === "deliverable.commit_revision" && g.fail ? (g.failed++, { answer: Promise.resolve({ ok: false, reason: "no room on the hub" }) }) : send(name, ...rest)); window.confirm = () => (g.asked++, false); return true; })()`);
      const p = await app.run(`(() => { const r = document.querySelector(${J(CELL)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...p, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
      await until(`(() => { const i = document.querySelector(${J(INPUT)}); return !!i && !i.disabled && i.value.trim() !== ""; })()`, "the cell");
      await app.run(`(document.querySelector(${J(INPUT)}).focus(), document.querySelector(${J(INPUT)}).select(), true)`);
      await app.send("Input.insertText", { text: "67890" });
      for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await until(`document.querySelector(${J(CELL)})?.textContent.replace(/\\D/g, "") === "67890"`, "typed");
      const url = await at();
      await path(s.name);
      await until(`__save.asked === 1`, "asked", 30_000);
      await sleep(500);
      assert.deepEqual(await app.run(`({ asked: __save.asked, full: !!document.querySelector(${J(FILE)}), cell: document.querySelector(${J(CELL)})?.textContent.replace(/\\D/g, ""), up: document.querySelector(${J(`${FILE} nav.u-cr`)})?.getClientRects().length > 0 })`), { asked: 1, full: true, cell: "67890", up: true });
      assert.equal(await at(), url, "the address stays");
      assert.equal(revisions(), before, "nothing saved");
      // The hub takes it now: the same press saves, closes and climbs, with no question.
      await app.run(`(__save.fail = false, true)`);
      await path(s.name);
      await until(`location.hash === ${J(`#/p/${s.project}/`)} && !document.querySelector(${J(FILE)})`, "left for the project", 30_000);
      await sleep(600);
      assert.equal(revisions(), before + 1, "saved once");
      assert.deepEqual(await app.run(`({ asked: __save.asked, left: document.querySelectorAll('[role="alertdialog"], .dlo').length })`), { asked: 1, left: 0 });
    });

    await t.test("walked by what is on screen: a helper five deep, its ask's card, the file in it, and up", async () => {
      await cold(T(4));
      const CARD = `[...document.querySelectorAll(".th article.ask")].find((e) => e.textContent.includes("Visual sign-off: the new headers"))`;
      await until(`!!${CARD} && ${CARD}.getClientRects().length > 0`, "the ask's card in the thread", 30_000);
      await app.run(`(${CARD}.scrollIntoView({ block: "center" }), true)`);
      const into = `${CARD}.querySelector(".rbk-sum, .rdl .lk")`;
      await until(`!!${into}`, "its way in");
      await app.run(`(${into}.click(), true)`);
      await until(`!!document.querySelector('.main.akv[data-ask="${s.ask}"]') && !!document.querySelector(".akpin .dlv-expand")`, "the ask", 30_000);
      await trailIs([s.name, "\u2026", TITLES[4]], "the ask stands under the helper");
      await app.run(`(document.querySelector(".akpin .dlv-expand").click(), true)`);
      await until(`JSON.stringify(${TRAIL(`${FILE} nav.u-cr`)}) === ${J(J(["\u2026", "Visual sign-off: the new headers"]))}`, "the file stands under the ask");
      await crumb("Visual sign-off: the new headers", `${FILE} nav.u-cr`);
      await until(`!document.querySelector(${J(FILE)})`, "the ask again");
      await crumb(TITLES[4]);
      await until(`location.hash === ${J(T(4))}`, "the helper");
    });

    await t.test("a deliverable's own page stands under its thread; a sub-outcome and its task, a wiki doc and a folder under theirs", async () => {
      await cold(`#/deliverable/${s.deliverable}`);
      await until(`(${TRAIL(".dlv-page nav.u-cr")} ?? []).at(-1) === ${J(TITLES[4])}`, "its thread, from outside");
      await go(s.project, { kind: "outcome", id: s.part });
      await trailIs([s.name, "Unified navigation"], "a sub-outcome");
      assert.ok(!(await app.run(`document.querySelector(".main.s10e").textContent`)).includes("Part of"));
      await go(s.project, { kind: "wiki", slug: s.wiki });
      await until(`(${TRAIL()} ?? []).length >= 3 && document.querySelector("#wk-dt")?.textContent.trim() === "How a trail is worked out"`, "a doc in its folders");
      await current("#wk-dt", "How a trail is worked out", "a doc");
      await go(null, { kind: "files", node: s.node ?? rows(app.hub, "node")[0].id, path: s.folder });
      await until(`document.querySelector(".fx-path .u-cr-leaf")?.textContent === "Reviews" && document.querySelector(".fx-path .u-cr-leaf [aria-current=page]") !== null`, "the path bar", 30_000);
      await crumb("Exports", ".fx-path nav.u-cr");
      await until(`document.querySelector(".fx-path .u-cr-leaf")?.textContent === "Exports"`, "the folder above", 20_000);
    });

    await t.test("a crumb is a link: its address is there, and a press with a key held is left to the browser", async () => {
      await cold(T(2));
      await trailIs([s.name, TITLES[0], TITLES[1]], "three deep");
      const link = `[...document.querySelectorAll("nav.u-cr a.u-cr-a")].at(-1)`;
      assert.equal(await app.run(`${link}.getAttribute("href")`), T(1));
      const kept = await app.run(`(() => { let taken = null; const on = (e) => { taken = e.defaultPrevented; e.preventDefault(); }; window.addEventListener("click", on, { once: true }); ${link}.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, button: 0 })); return { taken, hash: location.hash }; })()`);
      assert.equal(kept.hash, T(2), "the app stays where it is");
    });

    await t.test("a split's second pane names the threads above its own, and opens them in itself", async () => {
      await go(s.project, { kind: "none" });
      await thread(s.threads[0], TITLES[0]);
      await app.run(`(__pill.split.open(${J(s.threads[2])}, ${J(s.project)}), true)`);
      const second = `.th[data-split-role="secondary"] nav.u-cr`;
      await until(`!!document.querySelector(${J(second)})`, "the second pane's trail");
      assert.deepEqual(await trail(second), ["\u2026", TITLES[1]]);
      assert.equal(await app.run(`document.querySelector(${J(second)}).getAttribute("aria-label")`), "Breadcrumb, second pane");
      await crumb(TITLES[1], second);
      await until(`document.querySelector("#th-title-split")?.textContent.trim() === ${J(TITLES[1])}`, "opened in the second pane");
      assert.equal(await at(), T(0), "the first pane stays");
      await app.run(`(__pill.split.close(), true)`);
    });

    await t.test("a pop-out: none on its first screen, then a trail that starts there; its bar names the project once", async () => {
      await cold(T(3), "?popout=1");
      await until(`document.querySelector(".th #th-title")?.textContent.trim() === ${J(TITLES[3])}`, "the first screen");
      assert.equal(await trail(), null);
      await go(s.project, { kind: "thread", id: s.deep });
      await trailIs([TITLES[3]], "one screen on");
      await go(s.project, { kind: "needs", ask: s.ask });
      await trailIs([TITLES[3], TITLES[4]], "two on");
      await crumb(TITLES[3]);
      await until(`location.hash === ${J(T(3))}`, "the first screen again");
      assert.equal(await app.run(`document.querySelectorAll(".pob-prj").length`), 1);
      await go(s.project, { kind: "needs" });
      await until(`!!document.querySelector(".main.akn")`, "its Inbox");
      assert.equal(await app.run(`document.querySelectorAll(".pob-prj").length`), 0, "the Inbox's own pill names it");
    });

    // Every kind of screen whose own list, or none, is all that stands above it (#77171 P2-1): the window has no sidebar.
    await t.test("a wide pop-out: a task beside its list, Settings' pages, a doc by the tree, a contact by the list, the wiki itself: each leads back to the first screen", async () => {
      await cold(T(3), "?popout=1");
      await until(`document.querySelector(".th #th-title")?.textContent.trim() === ${J(TITLES[3])}`, "the first screen");
      const contact = rows(app.hub, "contact").find((c) => c.name);
      for (const [what, project, screen, there] of [
        ["a task beside its outcome's list", s.project, { kind: "outcome", id: s.outcome, item: s.topTask }, `!!document.querySelector(".main.s10e.tko .sp > .pn.ls") && document.querySelector(".main.s10e.tko .sp > .pn.ls").getClientRects().length > 0`],
        ["Settings, a project", null, { kind: "settings-page", area: "projects", path: [s.project] }, `!!document.querySelector(".us-page h1, .us-page .u-bar-t, .pjp .u-bar")`],
        ["a doc at the wiki's top, the tree beside it", s.project, { kind: "wiki", slug: s.topDoc }, `document.querySelector("#wk-dt")?.textContent.trim() === "Navigation rules" && !!document.querySelector(".wk .wk-nav")`],
        ["Settings, Models", null, { kind: "settings-page", area: "models" }, `!!document.querySelector(".us-page .u-bar")`],
        ["a contact, the Assistant's list beside it", null, { kind: "assistant", tab: "approved", sel: contact.id }, `!!document.querySelector(".asx:not(.astk)")`],
        ["the wiki", s.project, { kind: "wiki" }, `!!document.querySelector(".wk .wk-nav")`],
      ]) {
        await go(project, screen);
        await until(there, what, 20_000);
        await trailIs([TITLES[3]], what);
        if (screen.kind === "wiki" && !screen.slug) assert.deepEqual(await wikiName(), { words: "Wiki", whole: true }, "its name is whole beside the trail");
        await crumb(TITLES[3]);
        await until(`location.hash === ${J(T(3))}`, `${what}: the first screen again`);
      }
    });

    await t.test("the wiki with the sidebar folded: its trail over its name, which is whole", async () => {
      await cold(`#/p/${s.project}/wiki`);
      await until(`!!document.querySelector(".wk .wk-nav .wk-row")`, "the wiki", 30_000);
      assert.equal(await trail(".wk .wk-bar nav.u-cr"), null, "none while the project's list is beside it");
      const fold = `(document.activeElement?.blur?.(), window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\\\", code: "Backslash", metaKey: true, bubbles: true })), window.dispatchEvent(new KeyboardEvent("keyup", { key: "\\\\", code: "Backslash", bubbles: true })), true)`;
      await app.run(fold);
      await until(`document.querySelector(".app.r27").classList.contains("sb-off")`, "folded");
      await trailIs([s.name], "its project");
      assert.deepEqual(await wikiName(), { words: "Wiki", whole: true });
      const over = await app.run(`(() => { const n = document.querySelector(".wk .wk-bar nav.u-cr").getBoundingClientRect(), h = document.querySelector(".wk .wk-barl h1").getBoundingClientRect(); return h.top >= n.bottom - 1 && Math.abs(h.left - n.left) <= 1; })()`);
      assert.equal(over, true, "the name on the row under the trail, on its line");
      await crumb(s.name);
      await until(`location.hash === ${J(`#/p/${s.project}/`)}`, "the project");
      await app.run(fold);
    });
    await t.test("an entry of the Vault, shown beside its list: no page of its own, so nothing above the Vault but Settings beside it", async () => {
      await go(null, { kind: "settings-page", area: "vault", path: ["BUILD_TOKEN"] });
      await until(`document.querySelector(".us-page #us-t")?.textContent.trim() === "Vault"`, "the Vault's own name");
      await sleep(300);
      assert.deepEqual(await app.run(`[...document.querySelectorAll(".us-page > .u-bar .u-cr-a")].map((e) => e.textContent.trim())`), []);
    });
  } finally {
    await app.close();
  }
});

test("live, a phone: the parent a tap away, everything above in `\u2026`; asks, files and folders the same", LIVE, async (t) => {
  const { app, s, go, until, trailIs, crumb, path, thread, back, current, T } = await open(t, { width: 390, height: 844, finger: true });
  try {
    await t.test("a helper five deep: `\u2026` and its parent; any thread above in two taps; a swipe back never lands in what was left", async () => {
      for (const i of [0, 4]) await thread(s.threads[i], TITLES[i]);
      await trailIs(["\u2026", TITLES[3]], "five deep");
      await current("#th-title", TITLES[4], "a helper");
      const box = await app.run(`[...document.querySelectorAll("nav.u-cr .u-cr-a")].map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; })`);
      assert.ok(box.every(([w, h]) => w >= 44 && h >= 44), `44 by 44: ${J(box)}`);
      await path(TITLES[0]);
      await until(`location.hash === ${J(T(0))}`, "the first, two taps");
      await sleep(500);
      await back();
      await until(`location.hash === "#/"`, "Back: Home, where the first was opened from");
    });
    await t.test("a thread at the top: its project", async () => {
      await thread(s.threads[0], TITLES[0]);
      await trailIs([s.name], "one above");
      await crumb(s.name);
      await until(`location.hash === ${J(`#/p/${s.project}/`)}`, "the list");
    });
    await t.test("an ask from the Inbox, and the queue of a Settings page: the header stays in reach as the page scrolls", async () => {
      await go(null, { kind: "needs" });
      await go(null, { kind: "needs", ask: s.ask });
      await trailIs(["Inbox"], "an ask");
      await current(".akv-t", "Visual sign-off: the new headers", "an ask");
      await crumb("Inbox");
      await until(`location.hash === "#/inbox"`, "the Inbox");
      await go(null, { kind: "settings-page", area: "models" });
      await trailIs(["Settings"], "an area");
      await current(".u-bar-t", "Models", "a page");
      await until(`(() => { const m = document.querySelector(".main.us-main"); return m.scrollHeight > m.clientHeight + 200; })()`, "a page longer than the screen");
      const top = await app.run(`(async () => { const m = document.querySelector(".main.us-main"); m.scrollTop = 200; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const n = document.querySelector(".us-page nav.u-cr").getBoundingClientRect(); return { at: m.scrollTop, y: n.top, hit: !!document.elementFromPoint(n.left + 10, n.top + n.height / 2)?.closest("nav.u-cr") }; })()`);
      assert.ok(top.at >= 150 && top.y >= 0 && top.y < 40 && top.hit, `pinned over the page: ${J(top)}`);
      await go(null, { kind: "settings-page", area: "vault", path: ["BUILD_TOKEN"] });
      await trailIs(["\u2026", "Vault"], "an entry is a page of its own here");
      await go(null, { kind: "needs", home: true, ask: s.ask });
      await crumb("Inbox");
      await until(`location.hash === "#/inbox/home"`, "Home's own Inbox, not every place's");
    });
    await t.test("a file from an ask, over the phone: `\u2026` alone, so its name has the room; the ask is in the full path", async () => {
      await thread(s.deep, TITLES[4]);
      await go(s.project, { kind: "needs", ask: s.ask });
      await until(`!!document.querySelector(".akpin .dlv-expand, .akpin .akp-file .dlv-expand")`, "the pinned file", 30_000);
      await app.run(`(document.querySelector(".akpin .dlv-expand, .akpin .akp-file .dlv-expand").click(), true)`);
      const BAR = `[...document.querySelectorAll("section.dlv[data-placement=mobile] .dlv-bar")].find((e) => e.getClientRects().length)`;
      await until(`!!${BAR}?.querySelector("nav.u-cr")`, "over the phone", 20_000);
      const read = await app.run(`(() => { const b = ${BAR}, n = b.querySelector("nav.u-cr"), w = b.querySelector(".dlv-title-stem") ?? b.querySelector(".dlv-title"); return { crumbs: [...n.querySelectorAll(".u-cr-it")].map((li) => li.querySelector(".u-cr-l")?.textContent ?? "\u2026"), whole: w.scrollWidth <= w.clientWidth + 1 || w.getBoundingClientRect().width >= 72, says: w.textContent }; })()`);
      assert.deepEqual([read.crumbs, read.whole], [["\u2026"], true], J(read));
      await app.run(`(${BAR}.querySelector(".u-cr-more").click(), true)`);
      const row = `[...document.querySelectorAll(".u-cr-menu [role=menuitem]")].find((e) => e.textContent.trim() === "Visual sign-off: the new headers")`;
      await until(`!!${row}`, "the ask in the full path");
      await app.run(`(${row}.click(), true)`);
      await until(`!${BAR} && location.hash.endsWith(${J(s.ask)})`, "the ask");
    });
    await t.test("Find in a thread on a short phone: the sheet of results starts below the bar, however tall the head over it", async () => {
      const F = ".th > .lnp.tf-frame[data-mode=sheet]";
      const size = (height) => app.send("Emulation.setDeviceMetricsOverride", { width: 390, height, deviceScaleFactor: 0, mobile: true });
      try {
        await size(667);
        await thread(s.deep, TITLES[4]);
        await app.run(`(document.querySelector(".th .tf-open").click(), true)`);
        await until(`!!document.querySelector(".th .tf-in")`, "Find");
        await app.run(`(document.querySelector(".th .tf-in").focus(), true)`);
        await app.send("Input.insertText", { text: "the" });
        await app.run(`(() => { const b = document.querySelector(".th .tf-opts .tf-t[aria-pressed]"); if (b.getAttribute("aria-pressed") !== "true") b.click(); return true; })()`);
        for (const height of [667, 560, 844]) {
          await size(height);
          await until(`innerHeight === ${height} && !!document.querySelector(${J(F)}) && document.querySelector(${J(F)}).getAnimations().every((a) => a.playState === "finished")`, `the sheet at ${height}`);
          await sleep(300);
          const at = await app.run(`(() => { const f = document.querySelector(${J(F)}), b = document.querySelector(".th .tf-bar").getBoundingClientRect(), r = f.getBoundingClientRect(); return { bar: Math.round(b.bottom), sheet: Math.round(r.top), foot: Math.round(innerHeight - r.bottom), tall: Math.round(r.height), own: f.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 4)) }; })()`);
          console.log(`Find's sheet at ${height}: ${J(at)}`);
          assert.ok(at.sheet - at.bar >= 7 && at.foot === 0 && at.own, `${height}: ${J(at)}`);
          if (height === 844) assert.equal(at.tall, 600, "its own height where there is room");
        }
        await app.run(`(document.querySelector('.th .tf-b[aria-label="Close Find"]').click(), true)`);
        await until(`!document.querySelector(${J(F)})`, "put away");
      } finally {
        await size(844);
      }
    });
    await t.test("a phone on its side with the keys up: the row over the title gives its room to the conversation, and is back as they go", async () => {
      const size = (width, height) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
      const read = () => app.run(`(() => { const h = document.querySelector(".th > .thh"), t = h.querySelector("#th-title").getBoundingClientRect(), n = h.querySelector("nav.u-cr"); return { trail: !!n?.getClientRects().length, head: Math.round(h.getBoundingClientRect().height), msgs: Math.round(document.querySelector(".th > .msgs").getBoundingClientRect().height), title: t.height > 0 && t.top >= h.getBoundingClientRect().top, cut: (c => c.scrollHeight - c.clientHeight)(document.querySelector(".th > .cmp")) }; })()`);
      try {
        await thread(s.threads[0], TITLES[0]); // a helper's has no message box
        await size(844, 390);
        await until(`innerWidth === 844 && !!document.querySelector(".th > .thh nav.u-cr")?.getClientRects().length`, "the trail on its side");
        const rest = await read();
        await app.run(`(document.querySelector("#msg").focus(), true)`);
        await app.run(keysUp(190));
        await until(`document.documentElement.hasAttribute("data-u-kb")`, "the keys");
        await sleep(400);
        const typing = await read();
        console.log(`On its side: ${J({ rest, typing })}`);
        assert.ok(!typing.trail && typing.title && typing.head <= rest.head - 30 && typing.msgs >= 24, J({ rest, typing }));
        await app.run(keysDown);
        await app.run(`(document.activeElement?.blur(), true)`);
        await until(`!document.documentElement.hasAttribute("data-u-kb") && !!document.querySelector(".th > .thh nav.u-cr").getClientRects().length`, "the trail again");
        // (The conversation's height comes back a moment after the trail.)
        let back = await read();
        for (const end = Date.now() + 3_000; J(back) !== J(rest) && Date.now() < end; back = await read()) await sleep(50);
        assert.deepEqual(back, rest, "as it was");
      } finally {
        await app.run(keysDown);
        await size(390, 844);
        await until(`innerWidth === 390`, "upright again");
      }
    });
    await t.test("a folder six down: its parent; `\u2026` opens where this folder is, never a second list", async () => {
      await go(null, { kind: "files", node: s.node ?? rows(app.hub, "node")[0].id, path: s.folder });
      await until(`[...document.querySelectorAll(".fx nav.u-cr .u-cr-l")].at(-1)?.textContent === "Exports"`, "its parent", 30_000);
      await app.run(`(document.querySelector(".fx .u-cr-more").click(), true)`);
      await until(`!!document.querySelector(".fx-where-sheet")`, "the sheet");
      assert.equal(await app.run(`document.querySelectorAll(".u-cr-menu").length`), 0);
    });
  } finally {
    await app.close();
  }
});
