// NI-W2 in a real headless Chrome: the lab (test/fixtures/pr-deliverable-lab: the real Deliverable Surface and pull
// request adapter, the real pre-flight approval part and its pull request actions, under the app's stylesheets, the hub
// stood in) pressed as the member presses it. Pinned here:
// - a thread's card is live and quiet: the forge's mark, `acme/atlas #4182`, its state (the one badge), its title, then
//   one grid of names and values, its Checks, Reviews and Changes each their counts until opened, and only Refresh and
//   Open on GitHub at its first line's end (no action bar); its link opens with no opener or referrer and is never dragged;
// - the Side Panel adds the actions on one row, what is recommended first (Merge once it is ready, else Approve; an ask
//   offers what it recommends and never the other): Request changes opens one borderless composer in
//   the bar's place with its own Cancel and Request changes (never sent empty); Merge says its method, asks for a second
//   press (Cancel, Escape and any change to the card take the first back), then sends the method picked and the head it
//   was read at, and a refusal is said as the hub said it;
// - GitLab offers Squash and Merge commit (never Rebase), a draft's Merge not pressable; a merged Forgejo one no actions;
// - Compare sets rev 1 against rev 2 as a six-row ledger; Expanded on a desktop is one centred 720px column;
// - an ask's page in Inbox shows the live card and the actions, sent with the ask and its part, Decline its own No;
// - a snapshot that breaks its shape draws no card;
// - every frame passes the pictures' measures (pr-deliverable-shots.mjs `AUDIT`): no sideways scroll at 390, nothing
//   within 8px of the sides, every control 44px under a finger, full pills, no line, ring or shadow, no mid-dot.
//
//   CHROME=/path/to/chrome node --test test/pr-deliverable-browser.test.mjs

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { browser } from "./appdrop-release-shots.mjs";
import { freePort } from "./browser.mjs";
import { AUDIT } from "./pr-deliverable-shots.mjs";
import { LAB_PATH, labServer } from "./fixtures/pr-deliverable-lab/lab.mjs";
import { GITHUB_R2, GITHUB_READY } from "./fixtures/pr-deliverable-lab/snapshots.mjs";

const chrome = process.env.CHROME;
if (!chrome) throw new Error("CHROME is not set: the path to a headless Chrome");

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = {
  desk: { name: "desk", width: 1440, height: 900, finger: false },
  tablet: { name: "tablet", width: 834, height: 1194, finger: true },
  phone: { name: "phone", width: 390, height: 844, finger: true },
};
const LAB_AUDIT = AUDIT(".fpr, .fpr-delta, .fpp-acts", { page: true });
/** Past the half second Confirm and Cancel take no press for. */
const ARMED = 600;
const REJECT = "Pull request has new commits \u2014 refresh first";

const text = (sel) => `(document.querySelector(${J(sel)})?.textContent ?? "").replace(/\\s+/g, " ").trim()`;
const texts = (sel) => `[...document.querySelectorAll(${J(sel)})].map((x) => x.textContent.replace(/\\s+/g, " ").trim())`;
/** Presses the control whose words are `label` inside `scope`. */
const press = (label, scope = ".fpr, .fpp-acts") =>
  `(() => { const b = [...document.querySelectorAll(${J(scope)})].flatMap((s) => [...s.querySelectorAll("button")]).find((x) => x.textContent.replace(/\\s+/g, " ").trim() === ${J(label)} && !x.closest("[hidden]")); if (!b) return "none"; if (b.disabled) return "disabled"; b.click(); return true; })()`;
/** Presses the one control `sel` finds: false when it is not there or not pressable. */
const hit = (sel) => `(() => { const b = document.querySelector(${J(sel)}); if (!b || b.disabled) return false; b.click(); return true; })()`;
const there = (sel) => `!!document.querySelector(${J(sel)})`;
/** The line of the grid named `key` (`checks`), pressed to open it; what it says. */
const fold = (key) => `.fpr-sec[data-key="${key}"] > .fpr-fold`;
const value = (key) => text(`.fpr-sec[data-key="${key}"] .fpr-v`);
const opened = `[...document.querySelectorAll('.fpr-fold[aria-expanded="true"]')].map((b) => b.closest(".fpr-sec").dataset.key)`;
const type = (sel, words) =>
  `(() => { const t = document.querySelector(${J(sel)}); if (!t) return false; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; set.call(t, ${J(words)}); t.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`;
/** The card's quiet controls, by the names a reader hears. */
const UTILITY = `[...document.querySelectorAll(".fpr-util > *")].map((x) => x.getAttribute("aria-label"))`;
/** The icons at the end of the card's first line, its shell's own (Beside, Open) among them: one line, the forge's mark's own (an ask's may wrap under it), one edge apart. */
const ICONS = `(() => { const x = [...document.querySelectorAll(".fpr-util > *, .dlc-act")].map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left), top = document.querySelector(".fpr-id-top").getBoundingClientRect(), mark = document.querySelector(".fpr-id-top > .fpr-mark").getBoundingClientRect(); return { n: x.length, step: [...new Set(x.slice(1).map((r, i) => Math.round(r.left - x[i].left)))], off: Math.max(...x.map((r) => Math.abs(r.top + r.height / 2 - mark.top - mark.height / 2))) <= 1, clear: top.right <= x[0].left }; })()`;
const sent = (name) => `(globalThis.__prLab.sent || []).filter((s) => s.name === ${J(name)}).map((s) => s.args)`;

/** Waits until `expr` (an expression in the page) is truthy, at most `ms`: its last value. */
async function until(b, expr, ms = 10_000) {
  const t0 = Date.now();
  let v;
  while (!(v = await b.run(expr).catch(() => null)) && Date.now() - t0 < ms) await sleep(50);
  return v;
}
/** The commands sent so far by `name`, once at least `n` were (the hub's wrappers load at the first press). */
const sentSoon = (b, name, n = 1) => until(b, `(() => { const s = ${sent(name)}; return s.length >= ${n} ? s : null; })()`).then((v) => v ?? []);

let lab;
let base;
let desk;
let finger;

/** Opens the lab at `at` and waits until it says it drew, `ms` at most. */
async function open(b, at, ms = 30_000) {
  b.said.length = 0;
  await b.send("Page.navigate", { url: `${base}?${new URLSearchParams(at)}` });
  const t0 = Date.now();
  while (!(await b.run("!!window.__prLabDrawn").catch(() => false))) {
    if (Date.now() - t0 > ms) throw new Error(`${J(at)}: the lab did not draw (${b.said.join(" | ").slice(0, 2000)})`);
    await sleep(100);
  }
  await b.run("document.fonts.ready.then(() => true)");
  await sleep(200);
  return b.run("window.__prLabDrawn");
}

before(async () => {
  const port = await freePort();
  lab = await labServer({ port });
  await lab.listen();
  base = `http://127.0.0.1:${port}${LAB_PATH}`;
  desk = await browser(chrome, false);
  await desk.frame(FRAMES.desk);
  finger = await browser(chrome, true);
  // Vite compiles the app's modules at the first page: here, not in the first test's time.
  await open(desk, { surface: "thread", state: "github" }, 180_000);
});
after(async () => {
  desk?.close();
  finger?.close();
  await lab?.close();
});

describe("at a desk", () => {
  test("a thread's card: live and quiet, one grid with its lines folded, only Refresh and Open on GitHub", async () => {
    const drew = await open(desk, { surface: "thread", state: "github" });
    assert.ok(drew.card, "the card is drawn");
    assert.equal(await desk.run(text(".fpr-repo")), "acme/atlas");
    assert.equal(await desk.run(text(".fpr-ref")), "#4182");
    assert.equal(await desk.run(text(".fpr-state")), "Open");
    assert.equal(await desk.run(text(".fpr-title")), GITHUB_R2.title);
    assert.equal(await desk.run(`document.querySelector(".fpr-mark")?.dataset.forge`), "github");
    // One grid: each name once, each value in words.
    assert.deepEqual(await desk.run(texts(".fpr-grid .fpr-k")), ["Branch", "Author", "Merge", "Checks", "Reviews", "Changes"]);
    assert.deepEqual(await desk.run(texts(".fpr-flow .fpr-br")), ["feat/settlement-stream", "main"]);
    assert.equal(await desk.run(text(".fpr-author")), "dana-okafor");
    assert.equal(await desk.run(text(".fpr-sha")), "c41d07e");
    assert.equal(await desk.run(text(".fpr-merge")), "Blocked");
    assert.equal(await desk.run(value("checks")), "1 failed, 1 running, 4 passed");
    assert.equal(await desk.run(value("reviews")), "2 approved, 1 commented");
    assert.deepEqual(await desk.run(texts('.fpr-sec[data-key="changes"] .fpr-v > *')), ["+344", "\u221252", "10 files, 5 commits"]);
    assert.deepEqual(await desk.run(texts(".fpr-grid [data-fault]")), ["Blocked", "1 failed"], "the fault's colour on two words, nowhere else");
    // Every line folded until it is pressed; pressed again, folded again.
    assert.deepEqual(await desk.run(opened), []);
    assert.equal(await desk.run(there(".fpr-list")), false);
    assert.equal(await desk.run(hit(fold("changes"))), true);
    await sleep(80);
    assert.equal(await desk.run(`document.querySelectorAll(".fpr-files .fpr-file").length`), 10);
    assert.deepEqual(await desk.run(`[...document.querySelectorAll(".fpr-files .fpr-fs")].slice(0, 3).map((x) => x.textContent.trim())`), ["A", "M", "M"]);
    // Each side of a file's lines alone where it has one; a dash where no line changed; the name never cut.
    const figures = await desk.run(`Object.fromEntries([...document.querySelectorAll(".fpr-file")].map((li) => [li.querySelector(".fpr-fp").textContent, [...li.querySelectorAll(".fpr-fd > *")].map((x) => x.textContent)]))`);
    assert.deepEqual(figures["crates/ledger/src/settlement/stream.rs"], ["+164", ""]);
    assert.deepEqual(figures["crates/ledger/src/legacy_batch_writer.rs"], ["", "\u22128"]);
    assert.deepEqual(figures["crates/ledger/src/reconciler.rs"], ["+79", "\u221224"]);
    assert.deepEqual(figures["Cargo.lock"], ["\u2014"]);
    assert.equal(await desk.run(`[...document.querySelectorAll(".fpr-fp .fpr-keep")].every((n) => n.scrollWidth <= n.clientWidth + 1)`), true, "every file's name whole");
    assert.equal(await desk.run(`new Set([...document.querySelectorAll(".fpr-fd > .fpr-add")].map((x) => Math.round(x.getBoundingClientRect().right))).size`), 1, "the added column lines up");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    await desk.run(hit(fold("changes")));
    await desk.run(hit(fold("checks")));
    await desk.run(hit(fold("reviews")));
    await sleep(80);
    assert.deepEqual(await desk.run(opened), ["checks", "reviews"]);
    assert.deepEqual(await desk.run(`[...document.querySelectorAll(".fpr-ck")].map((li) => [li.querySelector(".fpr-li-n").textContent, li.querySelector(".fpr-li-v").textContent])`), [
      ["ci / unit (node 24)", "Failed"],
      ["e2e / chromium", "Running"],
      ["ci / build", "Passed"],
      ["ci / unit (node 22)", "Passed"],
      ["lint", "Passed"],
      ["codecov/patch", "Passed"],
    ], "a failure first");
    assert.deepEqual(await desk.run(`[...document.querySelectorAll(".fpr-rv")].map((li) => [li.querySelector(".fpr-li-n").textContent, li.querySelector(".fpr-li-v").textContent])`), [["priya-n", "Approved"], ["marcus-lindqvist", "Approved"], ["tomas-k", "Commented"]]);
    assert.equal(await desk.run(`new Set([...document.querySelectorAll(".fpr-li-v")].map((x) => Math.round(x.getBoundingClientRect().right))).size`), 1, "what each says, on one edge");
    // Refresh and Open on GitHub, and nothing that acts on the pull request.
    assert.deepEqual(await desk.run(UTILITY), ["Refresh", "Open on GitHub"]);
    assert.equal(await desk.run(`document.querySelector(".fpr").lastElementChild.className`), "fpr-grid", "nothing under its lines");
    assert.deepEqual(await desk.run(ICONS), { n: 3, step: [32], off: true, clear: true }, "Refresh, Open on GitHub and Beside, one line");
    assert.equal(await desk.run(`!!document.querySelector(".fpr-bar")`), false);
    const out = await desk.run(`(() => { const a = document.querySelector(".fpr-out"); return a && { href: a.getAttribute("href"), target: a.target, rel: a.rel, drag: a.getAttribute("draggable") }; })()`);
    assert.deepEqual(out, { href: GITHUB_R2.url, target: "_blank", rel: "noopener noreferrer", drag: "false" });
    assert.equal(await desk.run(`!!document.querySelector(".dlc-crop.dlc-live [inert], .dlc-crop.dlc-live[aria-hidden]")`), false, "pressed where it is");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("Refresh asks the hub for the pull request again, by its deliverable", async () => {
    await open(desk, { surface: "thread", state: "github" });
    assert.equal(await desk.run(hit(".fpr-refresh")), true);
    assert.deepEqual(await sentSoon(desk, "integration.pr_refresh"), [{ deliverable: "del_01MAF00000000000000000PR01" }]);
  });

  test("the Side Panel: Request changes opens one borderless composer, never sent empty, then sends the words", async () => {
    await open(desk, { surface: "panel", state: "github" });
    assert.deepEqual(await desk.run(texts(".fpr-bar button")), ["Approve", "Request changes", "Squash & merge", ""], "one row; the last its method's chevron");
    assert.equal(await desk.run(`new Set([...document.querySelectorAll(".fpr-bar button")].map((b) => Math.round(b.getBoundingClientRect().top))).size`), 1, "on one line in the Side Panel");
    assert.equal(await desk.run(press("Request changes")), true);
    await sleep(80);
    assert.equal(await desk.run(there(".fpr-bar-row")), false, "the composer stands in the bar's place");
    assert.equal(await desk.run(`document.activeElement?.classList.contains("fpr-ta")`), true, "its words take the focus");
    assert.deepEqual(await desk.run(texts(".fpr-compose-acts button")), ["Cancel", "Request changes"]);
    const look = await desk.run(`(() => { const c = getComputedStyle(document.querySelector(".fpr-compose")), t = getComputedStyle(document.querySelector(".fpr-ta")); return { radius: c.borderTopLeftRadius, border: c.borderTopWidth, ta: t.borderTopWidth, bg: t.backgroundColor, spell: document.querySelector(".fpr-ta").getAttribute("spellcheck") }; })()`);
    assert.deepEqual(look, { radius: "16px", border: "0px", ta: "0px", bg: "rgba(0, 0, 0, 0)", spell: "true" });
    assert.equal(await desk.run(press("Request changes", ".fpr-compose")), "disabled", "never sent empty");
    await desk.run(type(".fpr-ta", "Split the reconciler change out."));
    await sleep(50);
    assert.equal(await desk.run(press("Request changes", ".fpr-compose")), true);
    assert.deepEqual(await sentSoon(desk, "integration.pr_action"), [{ deliverable: "del_01MAF00000000000000000PR01", action: "request_changes", comment: "Split the reconciler change out.", head_sha: GITHUB_R2.head_sha }], "at the head drawn");
    assert.equal(await until(desk, `${text(".fpr-done")} || null`), "Changes requested");
    assert.equal(await desk.run(`!!document.querySelector(".fpr-compose")`), false);
    assert.equal(await desk.run(there(".fpr-bar-row")), true, "the actions are back");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    // Cancel: nothing sent, the actions back, the keyboard where it was.
    await open(desk, { surface: "panel", state: "github", compose: "1" });
    assert.equal(await desk.run(press("Cancel", ".fpr-compose")), true);
    assert.equal(await until(desk, `document.activeElement?.classList.contains("fpr-changes")`), true);
    assert.deepEqual(await desk.run(sent("integration.pr_action")), []);
    // Escape is Cancel, and goes no further than the composer.
    await open(desk, { surface: "panel", state: "github", compose: "1" });
    await desk.run(`(window.__escaped = 0, addEventListener("keydown", () => window.__escaped++), true)`);
    await until(desk, `document.activeElement?.classList.contains("fpr-ta")`);
    await desk.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
    assert.equal(await until(desk, `!document.querySelector(".fpr-compose") && ${there(".fpr-bar-row")}`), true);
    assert.equal(await until(desk, `document.activeElement?.classList.contains("fpr-changes")`), true);
    assert.equal(await desk.run("window.__escaped"), 0);
  });

  test("Merge asks for a second press in place, then sends the method and the head it was read at; a refusal is said as the hub said it", async () => {
    await open(desk, { surface: "panel", state: "github" });
    assert.equal(await desk.run(text(".fpr-merge-b")), "Squash & merge");
    const first = await desk.run(`(() => { const r = document.querySelector(".fpr-merge-b").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.equal(await desk.run(hit(".fpr-merge-b")), true);
    await sleep(80);
    assert.deepEqual(await desk.run(texts(".fpr-bar button")), ["Confirm squash & merge", "Cancel"], "one decision, in the bar's place");
    assert.deepEqual(await desk.run(sent("integration.pr_action")), [], "nothing sent by the first press");
    assert.equal(await until(desk, `document.activeElement?.classList.contains("fpr-confirm-x")`), true, "the keyboard on Cancel: a held Return never merges");
    assert.equal(await desk.run(`!!document.elementFromPoint(${first.x}, ${first.y})?.closest(".fpr-confirm-b")`), false, "a double press never lands on Confirm");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    await sleep(ARMED);
    assert.equal(await desk.run(hit(".fpr-confirm-b")), true);
    assert.deepEqual(await sentSoon(desk, "integration.pr_action"), [{ deliverable: "del_01MAF00000000000000000PR01", action: "merge", merge_method: "squash", head_sha: GITHUB_R2.head_sha }]);
    // Another method; refused: the hub's words, and Merge asks again.
    await open(desk, { surface: "panel", state: "github", reject: "1" });
    assert.equal(await desk.run(there(".fpr-seg")), false, "the methods folded away");
    await desk.run(hit(".fpr-merge-m"));
    await sleep(50);
    assert.deepEqual(await desk.run(texts(".fpr-seg-b")), ["Squash", "Merge commit", "Rebase"]);
    assert.equal(await desk.run(`document.querySelector('.fpr-seg-b[aria-checked="true"]')?.textContent.trim()`), "Squash");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    await desk.run(hit('.fpr-seg-b[data-method="rebase"]'));
    await sleep(50);
    assert.equal(await desk.run(there(".fpr-seg")), false, "picked: folded again");
    assert.equal(await desk.run(text(".fpr-merge-b")), "Rebase & merge");
    await desk.run(hit(".fpr-merge-b"));
    await sleep(50);
    assert.equal(await desk.run(text(".fpr-confirm-b")), "Confirm rebase & merge");
    await sleep(ARMED);
    await desk.run(hit(".fpr-confirm-b"));
    assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.merge_method, "rebase");
    assert.equal(await until(desk, `${text(".fpr-bar .fpr-err")} || null`), REJECT, "verbatim");
    assert.equal(await desk.run(`!!document.querySelector(".fpr-done")`), false);
    assert.equal(await desk.run(there(".fpr-confirm")), false, "a refused merge is asked for again from its first press");
    assert.equal(await until(desk, `document.activeElement?.classList.contains("fpr-merge-b")`), true, "the keyboard back on Merge");
  });

  test("Merge's first press is taken back by Cancel, Escape, or a pull request that moved", async () => {
    const arm = async () => {
      assert.equal(await desk.run(hit(".fpr-merge-b")), true);
      assert.equal(await until(desk, there(".fpr-confirm")), true);
    };
    await open(desk, { surface: "panel", state: "github", moves: "1" });
    await arm();
    await sleep(ARMED);
    await desk.run(hit(".fpr-confirm-x"));
    assert.equal(await until(desk, `document.activeElement?.classList.contains("fpr-merge-b")`), true, "Cancel leaves the keyboard on Merge");
    await arm();
    await until(desk, `document.activeElement?.classList.contains("fpr-confirm-x")`);
    await desk.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
    assert.equal(await until(desk, `!${there(".fpr-confirm")}`), true, "Escape");
    // A refresh that finds a new commit: the press was made on another head.
    await arm();
    await desk.run(hit(".fpr-refresh"));
    assert.equal(await until(desk, `${text(".fpr-sha")} === "0f1e2d3"`), true);
    assert.equal(await until(desk, `!${there(".fpr-confirm")} && ${there(".fpr-merge-b")}`), true, "asked for again on the new head");
    assert.deepEqual(await desk.run(sent("integration.pr_action")), [], "nothing was merged");
  });

  test("what is recommended leads: Merge once nothing is in its way, else Approve; a draft is offered no Merge", async () => {
    const lead = `(() => { const b = document.querySelector(".fpr-bar-row > :first-child"); return { pri: b.classList.contains("pri"), solid: document.querySelectorAll(".fpr-bar .pri").length, words: b.textContent.trim() }; })()`;
    await open(desk, { surface: "panel", state: "github-ready" });
    assert.deepEqual(await desk.run(texts(".fpr-bar button")), ["Squash & merge", "", "Approve", "Request changes"]);
    assert.deepEqual(await desk.run(lead), { pri: true, solid: 1, words: "Squash & merge" });
    assert.deepEqual(await desk.run(texts(".fpr-grid .fpr-k")), ["Branch", "Author", "Checks", "Reviews", "Changes"], "nothing in its way: no line says so");
    assert.equal(await desk.run(there(".fpr [data-fault]")), false);
    assert.equal(await desk.run(`new Set([...document.querySelectorAll(".fpr-bar button")].map((b) => Math.round(b.getBoundingClientRect().top))).size`), 1, "on one line in the Side Panel");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    // Pressed first in the bar: Cancel takes its very place, Confirm stands beside it.
    const at = await desk.run(`(() => { const r = document.querySelector(".fpr-split").getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width), x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await desk.run(hit(".fpr-merge-b"));
    await until(desk, there(".fpr-confirm"));
    assert.deepEqual(await desk.run(texts(".fpr-bar button")), ["Cancel", "Confirm squash & merge"]);
    assert.deepEqual(await desk.run(`(() => { const r = document.querySelector(".fpr-confirm-x").getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width) }; })()`), { l: at.l, w: at.w });
    assert.equal(await desk.run(`!!document.elementFromPoint(${at.x}, ${at.y})?.closest(".fpr-confirm-x")`), true);
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    await sleep(ARMED);
    await desk.run(hit(".fpr-confirm-b"));
    assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.head_sha, GITHUB_READY.head_sha);
    await open(desk, { surface: "panel", state: "github" });
    assert.deepEqual(await desk.run(lead), { pri: true, solid: 1, words: "Approve" }, "blocked");
    await open(desk, { surface: "panel", state: "gitlab" });
    assert.deepEqual(await desk.run(texts(".fpr-bar button")), ["Approve", "Request changes"], "a draft");
  });

  test("Approve names the head it was read at", async () => {
    await open(desk, { surface: "panel", state: "github" });
    assert.equal(await desk.run(press("Approve")), true);
    assert.deepEqual(await sentSoon(desk, "integration.pr_action"), [{ deliverable: "del_01MAF00000000000000000PR01", action: "approve", head_sha: GITHUB_R2.head_sha }]);
    assert.equal(await until(desk, `${text(".fpr-done")} || null`), "Approved");
  });

  test("the merge method: one Tab stop, the arrows and Home and End move the choice and the focus, right to left too", async () => {
    await open(desk, { surface: "panel", state: "github" });
    assert.deepEqual(await desk.run(`(() => { const m = document.querySelector(".fpr-merge-m"); return { open: m.getAttribute("aria-expanded"), name: m.getAttribute("aria-label") }; })()`), { open: "false", name: "Merge method: Squash" });
    await desk.run(hit(".fpr-merge-m"));
    assert.equal(await until(desk, `document.activeElement?.dataset?.method === "squash"`), true, "opened, the keyboard on the method picked");
    const tabs = `[...document.querySelectorAll(".fpr-seg-b")].map((b) => b.tabIndex)`;
    const key = (k) => `(() => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent("keydown", { key: ${J(k)}, bubbles: true, cancelable: true })); return true; })()`;
    const at = `(() => { const a = document.activeElement; return a?.classList.contains("fpr-seg-b") ? { focus: a.dataset.method, checked: document.querySelector('.fpr-seg-b[aria-checked="true"]')?.dataset.method } : null; })()`;
    assert.deepEqual(await desk.run(tabs), [0, -1, -1], "only the checked one");
    await desk.run(key("ArrowRight"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "merge", checked: "merge" });
    assert.deepEqual(await desk.run(tabs), [-1, 0, -1]);
    await desk.run(key("End"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "rebase", checked: "rebase" });
    await desk.run(key("ArrowDown"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "squash", checked: "squash" }, "round at the end");
    await desk.run(key("ArrowUp"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "rebase", checked: "rebase" });
    await desk.run(key("Home"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "squash", checked: "squash" });
    // Right to left: Right goes back, Left goes on; the arrow between head and base turns.
    await desk.run(`document.documentElement.dir = "rtl"`);
    await sleep(50);
    await desk.run(key("ArrowLeft"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "merge", checked: "merge" });
    await desk.run(key("ArrowRight"));
    await sleep(50);
    assert.deepEqual(await desk.run(at), { focus: "squash", checked: "squash" });
    assert.equal(await desk.run(`getComputedStyle(document.querySelector(".fpr-arrow")).transform`), "matrix(-1, 0, 0, 1, 0, 0)");
    await desk.run(`document.documentElement.removeAttribute("dir")`);
    await desk.run(key("End"));
    await sleep(50);
    assert.equal(await desk.run(text(".fpr-merge-b")), "Rebase & merge", "the button says the method the keys are on");
    await desk.run(key("Escape"));
    assert.equal(await until(desk, `!${there(".fpr-seg")} && document.activeElement?.classList.contains("fpr-merge-m")`), true, "Escape folds the methods away");
    await desk.run(hit(".fpr-merge-b"));
    await until(desk, there(".fpr-confirm"));
    await sleep(ARMED);
    await desk.run(hit(".fpr-confirm-b"));
    assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.merge_method, "rebase", "the method the keys left");
  });

  test("GitLab: Squash and Merge commit only, never Rebase; a draft offered no Merge; its number with a bang", async () => {
    await open(desk, { surface: "panel", state: "gitlab-open" });
    await desk.run(hit(".fpr-merge-m"));
    await until(desk, there(".fpr-seg"));
    assert.deepEqual(await desk.run(texts(".fpr-seg-b")), ["Squash", "Merge commit"]);
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    await open(desk, { surface: "panel", state: "gitlab" });
    assert.equal(await desk.run(text(".fpr-ref")), "!57");
    assert.equal(await desk.run(text(".fpr-state")), "Draft");
    assert.equal(await desk.run(text(".fpr-repo")), "platform/infra/deploy-tools");
    assert.equal(await desk.run(there(".fpr-merge")), false, "mergeability the forge has not said: no line");
    assert.equal(await desk.run(there(".fpr-split")), false);
    assert.equal(await desk.run(`document.querySelector(".fpr-approve").disabled`), false, "a draft is still reviewed");
    assert.deepEqual(await desk.run(UTILITY), ["Refresh", "Open on GitLab"]);
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("a merged Forgejo pull request: no actions, its state and its fork said", async () => {
    await open(desk, { surface: "panel", state: "forgejo" });
    assert.equal(await desk.run(text(".fpr-state")), "Merged");
    assert.equal(await desk.run(`!!document.querySelector(".fpr-bar")`), false);
    assert.equal(await desk.run(text(".fpr-flow")), "fix/thumb-evict\u2192mainFork");
    assert.deepEqual(await desk.run(texts(".fpr-grid .fpr-k")), ["Branch", "Author", "Checks", "Reviews", "Changes"], "its branches and its fork, no mergeability");
    assert.deepEqual(await desk.run(UTILITY), ["Refresh", "Open on Forgejo"]);
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("Compare: rev 1 against rev 2, the five lines that moved, on the card's own edges", async () => {
    const drew = await open(desk, { surface: "compare", state: "github" });
    assert.ok(drew.delta);
    assert.deepEqual(await desk.run(texts(".fpr-dr:not(.fpr-dh) .fpr-dk")), ["Commit", "Changes", "Checks", "Reviews", "Merge"], "its state did not move");
    assert.deepEqual(await desk.run(texts('.fpr-dr[data-key="head"] .fpr-dt')), ["8f3c2a1", "c41d07e"]);
    assert.deepEqual(await desk.run(texts('.fpr-dr[data-key="checks"] > [role=cell]')), ["1 running, 3 queued, 2 passed", "1 failed, 1 running, 4 passed"]);
    assert.deepEqual(await desk.run(texts('.fpr-dr[data-key="diff"] > [role=cell]')), ["+312 \u221247 9 files", "+344 \u221252 10 files"]);
    assert.deepEqual(await desk.run(opened), [], "the cards under it folded");
    // Only the words that moved are marked.
    assert.deepEqual(await desk.run(texts('.fpr-dr[data-key="checks"] [data-moved]')), ["1 failed", "4 passed"], "1 running stood on both sides");
    assert.deepEqual(await desk.run(texts('.fpr-dr[data-key="reviews"] [data-moved]')), ["2 approved"]);
    assert.deepEqual(await desk.run(texts(".fpr-dt[data-fault]")), ["1 failed", "Blocked"]);
    assert.equal(await desk.run(`!!document.querySelector(".fpr-bar")`), false, "no action in Compare");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("Expanded on a desktop: one centred column of at most 720px, its actions under it", async () => {
    await open(desk, { surface: "fullpage", state: "github" });
    const box = await desk.run(`(() => { const c = document.querySelector(".fpr-id").getBoundingClientRect(), h = document.querySelector(".fpr-host").getBoundingClientRect(); return { w: Math.round(c.width), l: Math.round(c.left - h.left), r: Math.round(h.right - c.right) }; })()`);
    assert.ok(box.w <= 720 && box.w > 600, J(box));
    assert.ok(Math.abs(box.l - box.r) <= 2, `centred: ${J(box)}`);
    assert.equal(await desk.run(`!!document.querySelector(".fpr-bar")`), true);
    assert.deepEqual(await desk.run(opened), ["checks", "changes"], "its checks and its files open where there is room");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("an ask in Inbox: the live card and its actions, sent with the ask and its part; Decline is the ask's own No", async () => {
    const drew = await open(desk, { surface: "inbox", state: "github" });
    assert.ok(drew.bar, "the actions are drawn once the card has read the pull request");
    assert.equal(await desk.run(`!!document.querySelector(".fpp-live .fpr")`), true);
    assert.equal(await desk.run(`!!document.querySelector(".nip-acts .u-btn.pri")`), false, "never the part's own Approve");
    assert.deepEqual(await desk.run(texts(".fpp-acts .fpr-bar button")), ["Squash & merge", "", "Request changes", "Decline"], "what the ask recommends, and no Approve beside it");
    assert.deepEqual(await desk.run(texts(".fpp-acts .pri")), ["Squash & merge"]);
    // Its own facts read on the card's edges.
    assert.equal(await desk.run(`new Set([...document.querySelectorAll(".nip-kv dd, .fpr-v")].map((x) => Math.round(x.getBoundingClientRect().left))).size`), 1, "every value on one edge, the ask's and the card's");
    // What the card says is not said again over it; what it does not say is.
    assert.equal(await desk.run(there(".nip-who")), false);
    assert.deepEqual(await desk.run(texts(".nip-kv dt")), ["Release", "Undo"]);
    await desk.run(hit(".fpp-acts .fpr-merge-b"));
    const [m] = await sentSoon(desk, "integration.pr_action");
    assert.deepEqual({ ask: m.ask, part: m.part, action: m.action, merge_method: m.merge_method, head_sha: m.head_sha, deliverable: m.deliverable }, { ask: "ask_01MAF00000000000000000ASK1", part: "p1", action: "merge", merge_method: "squash", head_sha: GITHUB_R2.head_sha, deliverable: "del_01MAF00000000000000000PR01" }, "the pull request drawn, always named");
    await open(desk, { surface: "inbox", state: "github" });
    assert.equal(await desk.run(press("Decline")), true);
    const [no] = await sentSoon(desk, "ask.answer");
    assert.deepEqual({ ask: no.ask, part: no.part, value: no.value, through: no.through }, { ask: "ask_01MAF00000000000000000ASK1", part: "p1", value: { kind: "no" }, through: "web" });
    await open(desk, { surface: "inbox", state: "github", compose: "1" });
    assert.equal(await desk.run(`!!document.querySelector(".fpp-acts .fpr-compose textarea")`), true);
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("an ask offers what it recommends: a review no Merge, a merge no Approve; one that says neither, both", async () => {
    const bar = texts(".fpp-acts .fpr-bar button");
    for (const [intent, says] of [
      ["merge", ["Squash & merge", "", "Request changes", "Decline"]],
      ["words", ["Squash & merge", "", "Request changes", "Decline"]],
      ["approve", ["Approve", "Request changes", "Decline"]],
      ["none", ["Approve", "Request changes", "Squash & merge", "", "Decline"]],
    ]) {
      await open(desk, { surface: "inbox", state: "github", intent });
      assert.deepEqual(await desk.run(bar), says, intent);
      assert.equal(await desk.run(`document.querySelectorAll(".fpp-acts .pri").length`), 1, `${intent}: one solid button`);
      assert.deepEqual(await desk.run(LAB_AUDIT), [], intent);
    }
    // A review ask of a pull request ready to merge offers no Merge all the same, and sends the approval at its first press.
    await open(desk, { surface: "inbox", state: "github-ready", intent: "approve" });
    assert.deepEqual(await desk.run(bar), ["Approve", "Request changes", "Decline"]);
    await desk.run(hit(".fpp-acts .fpr-approve"));
    assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.action, "approve");
  });

  test("an ask that does not say to merge leads with Approve, and its Merge is confirmed first; one that does merges at one press", async () => {
    const bar = texts(".fpp-acts .fpr-bar button");
    const solid = texts(".fpp-acts .pri");
    // Ready to merge, its own button's word Merge: still never one press.
    for (const action of ["Update pull request?", "Close pull request?", "Rebase onto main", "Merge main into feat/x", "Merge conflicts fixed, review again"]) {
      await open(desk, { surface: "inbox", state: "github-ready", action, label: "Merge" });
      assert.deepEqual(await desk.run(bar), ["Approve", "Request changes", "Squash & merge", "", "Decline"], action);
      assert.deepEqual(await desk.run(solid), ["Approve"], action);
      await desk.run(hit(".fpp-acts .fpr-merge-b"));
      assert.equal(await until(desk, there(".fpp-acts .fpr-confirm")), true, action);
      await sleep(200);
      assert.deepEqual(await desk.run(sent("integration.pr_action")), [], `${action}: nothing merged at the first press`);
      assert.deepEqual(await desk.run(LAB_AUDIT), [], action);
    }
    await sleep(ARMED);
    await desk.run(hit(".fpp-acts .fpr-confirm-b"));
    assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.action, "merge", "at its second");
    for (const at of [{ action: "Merge pull request?" }, { action: "Merge acme/atlas #4182" }, { intent: "merge" }]) {
      await open(desk, { surface: "inbox", state: "github-ready", ...at });
      assert.deepEqual(await desk.run(solid), ["Squash & merge"], J(at));
      await desk.run(hit(".fpp-acts .fpr-merge-b"));
      assert.equal((await sentSoon(desk, "integration.pr_action"))[0]?.action, "merge", J(at));
      assert.equal(await desk.run(there(".fpr-confirm")), false, J(at));
    }
  });

  test("an ask that names another base than its pull request's says so over the card", async () => {
    await open(desk, { surface: "inbox", state: "github", facts: "other" });
    assert.deepEqual(await desk.run(texts(".nip-kv dt")), ["Into", "Release", "Undo"]);
    assert.equal(await desk.run(text(".nip-kv dd")), "production from feat/settlement-stream");
  });

  test("an ask whose pin is a file kept under the pull request's media type: no pull request card or actions, the part's own", async () => {
    const drew = await open(desk, { surface: "inbox", state: "github", spoof: "1" });
    assert.ok(!drew.card && !drew.bar, J(drew));
    assert.equal(await desk.run(`!!document.querySelector(".fpp-live, .fpr-bar, .fpr-merge-b, .fpr-approve")`), false, "no pull request actions");
    assert.equal(await desk.run(`!!document.querySelector(".nip-acts .u-btn.pri")`), true, "the part's own Approve");
    assert.equal(await desk.run(`document.querySelectorAll(".nip-files .nip-file").length`), 1, "its pin a file's row");
    assert.equal(await desk.run(`(globalThis.__prLab.sent || []).some((s) => s.name === "integration.pr_action")`), false);
  });

  test("an ask whose pin declares no media type, to a forge's card: the live card and its actions all the same", async () => {
    const drew = await open(desk, { surface: "inbox", state: "github", untyped: "1" });
    assert.ok(drew.card && drew.bar, J(drew));
    assert.equal(await desk.run(`!!document.querySelector(".fpp-live .fpr")`), true);
    assert.equal(await desk.run(press("Squash & merge")), true);
    const [a] = await sentSoon(desk, "integration.pr_action");
    assert.deepEqual({ action: a.action, deliverable: a.deliverable, head_sha: a.head_sha }, { action: "merge", deliverable: "del_01MAF00000000000000000PR01", head_sha: GITHUB_R2.head_sha });
  });

  test("a hub that does not take the pull request commands: the card read-only, its link alone; an ask answered by its own buttons", async () => {
    for (const surface of ["thread", "panel", "fullpage"]) {
      const drew = await open(desk, { surface, state: "github", hub: "old" });
      assert.ok(drew.card && !drew.bar, `${surface}: ${J(drew)}`);
      assert.deepEqual(await desk.run(UTILITY), ["Open on GitHub"], surface);
      assert.deepEqual(await desk.run(LAB_AUDIT), []);
    }
    const drew = await open(desk, { surface: "inbox", state: "github", hub: "old" });
    assert.ok(drew.card && !drew.bar, J(drew));
    assert.equal(await desk.run(`!!document.querySelector(".fpr-refresh, .fpr-approve, .fpr-merge-b, .fpr-changes")`), false);
    assert.deepEqual(await desk.run(texts(".nip-acts .u-btn")), ["Merge", "Decline"], "the part's own");
    await desk.run(`document.querySelector(".nip-acts .u-btn.pri").click()`);
    const [yes] = await sentSoon(desk, "ask.answer");
    assert.deepEqual({ part: yes.part, value: yes.value, through: yes.through }, { part: "p1", value: { kind: "yes" }, through: "web" });
    assert.deepEqual(await desk.run(`(globalThis.__prLab.sent || []).map((s) => s.name).filter((n) => n.startsWith("integration.pr_"))`), [], "neither command sent");
  });

  test("a hub that does not offer the card: a plain file in every place, the ask's target and own buttons, no word of the card", async () => {
    for (const surface of ["thread", "panel", "fullpage", "inbox", "card"]) {
      const drew = await open(desk, { surface, state: "github", hub: "hidden" });
      assert.ok(!drew.card && !drew.bar && !drew.refused, `${surface}: ${J(drew)}`);
      if (surface === "inbox" || surface === "card") {
        assert.deepEqual(await desk.run(texts(".nip-acts .u-btn")), ["Merge", "Decline"], surface);
        assert.equal(await desk.run(`document.querySelectorAll(".nip-files .nip-file").length`), 1, `${surface}: its pin is a file's row`);
      } else {
        assert.equal(await desk.run(`!!document.querySelector(".dlv-fallback")`), true, surface);
      }
      assert.equal(await desk.run(`!!document.querySelector(".fpr, .fpr-host, .fpr-wait, .fpr-bar, .fpp-acts")`), false, surface);
    }
  });

  test("before the hub says what it takes, an ask offers no Merge that would only answer it, and no card", async () => {
    const drew = await open(desk, { surface: "inbox", state: "github", hub: "away" });
    assert.ok(!drew.card && !drew.bar, J(drew));
    assert.equal(await desk.run(`!!document.querySelector(".fpr-wait")`), true);
    assert.equal(await desk.run(`!!document.querySelector(".nip-acts .u-btn, .fpr, .fpr-refresh, .dlv-fallback")`), false);
  });

  test("a part that waits on an earlier one: that answered first, then the forge; not yet, nothing is sent", async () => {
    const names = `(globalThis.__prLab.sent || []).filter((s) => s.name !== "deliverables.get").map((s) => s.name + (s.args.part ? ":" + s.args.part : ""))`;
    await open(desk, { surface: "inbox", state: "github", waits: "ok" });
    await desk.run(hit(".fpp-acts .fpr-merge-b"));
    const [act] = await sentSoon(desk, "integration.pr_action");
    assert.equal(act.head_sha, GITHUB_R2.head_sha, "at the head read as it was pressed");
    assert.deepEqual(await desk.run(names), ["ask.answer:p0", "integration.pr_action:p1"]);
    assert.deepEqual((await desk.run(sent("ask.answer")))[0].before, { kind: "yes" }, "told the yes a merge settles it with");
    await open(desk, { surface: "inbox", state: "github", waits: "ok" });
    await desk.run(hit(".fpp-acts .fpr-decline"));
    await sentSoon(desk, "ask.answer", 2);
    assert.deepEqual(await desk.run(names), ["ask.answer:p0", "ask.answer:p1"], "Decline waits alike");
    assert.deepEqual((await desk.run(sent("ask.answer")))[0].before, { kind: "no" });
    for (const press of [".fpr-merge-b", ".fpr-decline"]) {
      await open(desk, { surface: "inbox", state: "github", waits: "stuck" });
      await desk.run(hit(`.fpp-acts ${press}`));
      assert.match(await until(desk, `${text(".fpp-acts .fpr-err")} || null`), /Answer the question above first\./, press);
      assert.deepEqual(await desk.run(names), [], `${press}: nothing sent`);
    }
    await open(desk, { surface: "inbox", state: "github", reject: "inactive" });
    await desk.run(hit(".fpp-acts .fpr-merge-b"));
    assert.match(await until(desk, `${text(".fpp-acts .fpr-err")} || null`), /Answer the earlier question first, then try again\./);
  });

  test("an action the forge took on an ask it did not settle: what was done where, the ask still open", async () => {
    await open(desk, { surface: "inbox", state: "github", unsettled: "1" });
    await desk.run(`document.querySelector(".fpp-acts .fpr-merge-b").click()`);
    assert.equal(await until(desk, `${text(".fpp-acts .fpr-done")} || null`), "Merged on GitHub \u2014 ask still open");
    assert.equal(await desk.run(`!!document.querySelector(".fpp-acts .fpr-err")`), false);
    assert.equal(await desk.run(there(".fpp-acts .fpr-decline")), false, "No is no answer to a merge that happened");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
    // An approval the ask was not settled with: No still answers it.
    await open(desk, { surface: "inbox", state: "github", intent: "approve", unsettled: "1" });
    await desk.run(hit(".fpp-acts .fpr-approve"));
    assert.equal(await until(desk, `${text(".fpp-acts .fpr-done")} || null`), "Approved on GitHub \u2014 ask still open");
    assert.equal(await desk.run(there(".fpp-acts .fpr-decline")), true);
    // As a merge does, answered with the pull request merged: the bar leaves the page, the words stay.
    await open(desk, { surface: "inbox", state: "github", unsettled: "merged" });
    await desk.run(hit(".fpp-acts .fpr-merge-b"));
    assert.equal(await until(desk, `${text(".fpr-state")} === "Merged"`), true);
    assert.equal(await desk.run(there(".fpp-acts .fpr-bar")), false);
    assert.equal(await desk.run(text(".fpp-acts .fpr-done")), "Merged on GitHub \u2014 ask still open");
    assert.deepEqual(await desk.run(texts(".fpp-acts button")), [], "nor Decline under them");
    assert.deepEqual(await desk.run(LAB_AUDIT), []);
  });

  test("an ask opened with the hub's line down: no buttons however long, then its card and actions once a line opens", async () => {
    await open(desk, { surface: "inbox", state: "github", line: "down" });
    const buttons = `[...document.querySelectorAll(".akq-b :is(.nip-acts, .fpp-acts) button")].map((b) => b.textContent.trim())`;
    assert.deepEqual(await desk.run(buttons), []);
    // Longer than a refused read is asked again for (0, 1.5, 4.5 and 10.5 s).
    for (let s = 0; s < 12; s++) {
      await sleep(1000);
      assert.deepEqual(await desk.run(buttons), [], `${s + 1} s: never a Merge that only answers the ask`);
    }
    await desk.run(`(window.__prLab.back(), true)`);
    assert.equal(await until(desk, there(".fpp-acts .fpr-merge-b")), true, "the pull request's own actions");
    assert.equal(await desk.run(there(".fpp-live .fpr")), true, "on its live card");
    assert.equal(await desk.run(there(".nip-acts .u-btn.pri")), false);
    await desk.run(hit(".fpp-acts .fpr-merge-b"));
    const [m] = await sentSoon(desk, "integration.pr_action");
    assert.deepEqual({ action: m?.action, deliverable: m?.deliverable, head_sha: m?.head_sha }, { action: "merge", deliverable: "del_01MAF00000000000000000PR01", head_sha: GITHUB_R2.head_sha });
    assert.deepEqual(await desk.run(sent("ask.answer")), []);
  });

  test("a snapshot whose link is not on its host draws no card", async () => {
    const drew = await open(desk, { surface: "panel", state: "bad" });
    assert.ok(drew.refused && !drew.card);
    assert.equal(await desk.run(`document.body.innerHTML.includes("evil.example")`), false);
  });
});

describe("under a finger", () => {
  for (const [frame, at] of [
    ["phone", { surface: "thread", state: "github" }],
    ["phone", { surface: "mobile", state: "github" }],
    ["phone", { surface: "mobile", state: "gitlab" }],
    ["phone", { surface: "mobile", state: "github-ready" }],
    ["phone", { surface: "inbox", state: "github-ready", intent: "approve" }],
    ["phone", { surface: "compare", state: "github" }],
    ["phone", { surface: "inbox", state: "github", compose: "1" }],
    ["phone", { surface: "card", state: "github" }],
    ["tablet", { surface: "fullpage", state: "github" }],
    ["tablet", { surface: "thread", state: "forgejo" }],
    ["tablet", { surface: "inbox", state: "github", compose: "1" }],
  ]) {
    test(`${frame}: ${at.surface} ${at.state}${at.compose ? " with Request changes open" : ""}: no sideways scroll, 44px targets, the gate`, async () => {
      await finger.frame(FRAMES[frame]);
      for (const mode of ["ink", "paper"]) {
        const drew = await open(finger, { ...at, mode });
        assert.ok(drew.card, J(drew));
        assert.equal(await finger.run(`matchMedia("(pointer: coarse)").matches`), true);
        assert.deepEqual(await finger.run(LAB_AUDIT), [], `${mode}`);
        // Opened, its lines hold a thumb too, and still stand on their edges.
        await finger.run(`(document.querySelectorAll('.fpr-fold[aria-expanded="false"]').forEach((b) => b.click()), true)`);
        await sleep(80);
        assert.deepEqual(await finger.run(LAB_AUDIT), [], `${mode}: opened`);
        if (["thread", "inbox", "card"].includes(at.surface)) assert.deepEqual(await finger.run(ICONS), { n: 3, step: [44], off: true, clear: true }, `${mode}: one line on ${frame}`);
        const boxes = await finger.run(`(() => { const r = [...document.querySelectorAll(".fpr :is(button, a), .dlc-act")].filter((x) => x.getClientRects().length).map((x) => x.getBoundingClientRect()); return r.some((p, i) => r.some((q, j) => j > i && p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5)); })()`);
        assert.equal(boxes, false, `${mode}: no two boxes meet`);
      }
    });
  }

  // A double tap as a thumb makes one, at the end of the page, where the bar's lines are the last thing on it.
  // In the bar's last place (blocked, Approve first) and in its first (ready).
  for (const [height, gap, methods, state] of [
    [844, 150, false, "github"],
    [844, 300, false, "github"],
    [664, 150, false, "github"],
    [664, 300, false, "github"],
    [844, 150, true, "github"],
    [844, 150, false, "github-ready"],
    [844, 300, false, "github-ready"],
    [664, 300, false, "github-ready"],
    [844, 150, true, "github-ready"],
  ]) {
    test(`a phone 390x${height}, ${state}: Merge tapped twice ${gap} ms apart${methods ? " with its methods open" : ""} never merges`, async () => {
      await finger.frame({ ...FRAMES.phone, height });
      await open(finger, { surface: "mobile", state });
      const end = `(() => { for (let a = document.querySelector(".fpr-bar"); a; a = a.parentElement) a.scrollTop = 1e6; return true; })()`;
      if (methods) {
        await finger.run(hit(".fpr-merge-m"));
        assert.equal(await until(finger, there(".fpr-seg")), true);
      }
      await finger.run(end);
      await sleep(100);
      const at = await finger.run(`(() => { const r = document.querySelector(".fpr-merge-b").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const tap = async () => {
        await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
        await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const tall = await finger.run(`document.querySelector(".fpr-bar").offsetHeight`);
      await finger.run(`(window.__taps = [], addEventListener("click", (e) => window.__taps.push(e.target.closest("button")?.className ?? ""), true), true)`);
      await tap();
      await sleep(gap);
      await tap();
      await sleep(400);
      const taps = await finger.run("window.__taps");
      assert.equal(taps.length, 2, `both taps landed: ${J(taps)}`);
      assert.match(taps[0], /fpr-merge-b/);
      assert.match(taps[1], /fpr-confirm-x/, "Cancel is where Merge was, Confirm never");
      assert.equal(await finger.run(`document.querySelector(".fpr-bar").offsetHeight`), tall, "nothing on the page moved");
      assert.deepEqual(await finger.run(sent("integration.pr_action")), [], "nothing merged");
      assert.equal(await finger.run(there(".fpr-confirm")), true, "still asked: the second tap did not take it back either");
      assert.deepEqual(await finger.run(LAB_AUDIT), []);
      // Pressed on purpose, it merges.
      await sleep(ARMED);
      await finger.run(hit(".fpr-confirm-b"));
      assert.equal((await sentSoon(finger, "integration.pr_action"))[0]?.action, "merge");
    });
  }

  // A second tap after the half second, near Merge's far end, on every phone's width: Cancel or nothing, never Confirm.
  // Ready (Merge first), blocked (Approve first), and an ask that leaves Merge to be confirmed.
  for (const width of [390, 412, 420, 430]) {
    test(`a phone ${width} wide: a tap where Merge was never lands on Confirm, however late`, async () => {
      await finger.frame({ ...FRAMES.phone, width });
      for (const at of [
        { surface: "mobile", state: "github-ready" },
        { surface: "mobile", state: "github" },
        { surface: "inbox", state: "github-ready", intent: "none" },
        { surface: "card", state: "github", intent: "none" },
      ]) {
        const said = `${width} ${J(at)}`;
        await open(finger, at);
        await finger.run(`(() => { document.querySelector(".fpr-bar").scrollIntoView({ block: "end" }); return true; })()`);
        await sleep(100);
        const m = await finger.run(`(() => { const r = document.querySelector(".fpr-merge-b").getBoundingClientRect(), s = document.querySelector(".fpr-split").getBoundingClientRect(); return { l: s.left, r: s.right, x: r.right - 6, y: r.top + r.height / 2, top: r.top, bottom: r.bottom }; })()`);
        const tall = await finger.run(`document.querySelector(".fpr-bar").offsetHeight`);
        const tap = async () => {
          await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: m.x, y: m.y }] });
          await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        };
        await tap();
        assert.equal(await until(finger, there(".fpr-confirm")), true, said);
        // Everywhere Merge and its method stood, and the whole of its line: Cancel is there, Confirm nowhere on it.
        const over = await finger.run(`[...document.querySelectorAll(".fpr-confirm > *")].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(r.width) === Math.round(b.parentElement.getBoundingClientRect().width), r.top < ${m.bottom - 1} && r.bottom > ${m.top + 1}]; })`);
        assert.deepEqual(over.sort(), [["Cancel", true, true], ["Confirm squash & merge", true, false]], said);
        assert.equal(await finger.run(`document.querySelector(".fpr-bar").offsetHeight`), tall, `${said}: nothing on the page moved`);
        assert.deepEqual(await finger.run(LAB_AUDIT), [], said);
        await sleep(650);
        await tap();
        await sleep(300);
        assert.deepEqual(await finger.run(sent("integration.pr_action")), [], `${said}: nothing merged`);
        assert.equal(await finger.run(there(".fpr-confirm")), false, `${said}: taken back`);
      }
    });
  }

  test("Confirm takes no press within half a second of the first, wherever it is", async () => {
    await finger.frame(FRAMES.phone);
    await open(finger, { surface: "mobile", state: "github" });
    await finger.run(hit(".fpr-merge-b"));
    assert.equal(await until(finger, there(".fpr-confirm")), true);
    await finger.run(hit(".fpr-confirm-b"));
    await sleep(100);
    assert.deepEqual(await finger.run(sent("integration.pr_action")), []);
    await sleep(ARMED);
    await finger.run(hit(".fpr-confirm-b"));
    assert.equal((await sentSoon(finger, "integration.pr_action")).length, 1);
  });

  test("a phone's file list cuts a long path in its folders, never in the file's name", async () => {
    await finger.frame(FRAMES.phone);
    await open(finger, { surface: "mobile", state: "github" });
    assert.deepEqual(await finger.run(opened), [], "folded on a phone: the whole card and its actions on one screen");
    assert.equal(await finger.run(`document.querySelector(".fpr-bar").getBoundingClientRect().bottom <= innerHeight`), true);
    await finger.run(hit(fold("changes")));
    await until(finger, there(".fpr-file"));
    const cut = `(sel) => [...document.querySelectorAll(sel)].filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent)`;
    assert.ok((await finger.run(`(${cut})(".fpr-fp .fpr-cut")`)).length > 0, "a folder is cut at this width");
    assert.deepEqual(await finger.run(`(${cut})(".fpr-fp .fpr-keep")`), []);
  });

  test("the repository on a phone: whole where it fits, its own name alone on the narrowest card, never a stub of its owner; an ask's always whole", async () => {
    await finger.frame(FRAMES.phone);
    const said = `(() => { const r = document.querySelector(".fpr-repo"), box = r.getBoundingClientRect(); return [...r.children].filter((x) => { const y = x.getBoundingClientRect(); return y.top >= box.top - 1 && y.bottom <= box.bottom + 1; }).map((x) => x.textContent + (x.scrollWidth > x.clientWidth + 1 ? " (cut)" : "")).join(""); })()`;
    const whole = `(() => {
      const line = document.querySelector(".fpp-live .fpr-id-top"), box = line.getBoundingClientRect(), card = document.querySelector(".fpp-live").getBoundingClientRect();
      const owner = line.querySelector(".fpr-owner"), o = owner.getBoundingClientRect();
      const inside = (r, by) => r.left >= by.left - 1 && r.right <= by.right + 1 && r.top >= by.top - 1 && r.bottom <= by.bottom + 1;
      return {
        owner: getComputedStyle(owner).display !== "none" && o.width > 0 && !owner.closest("[aria-hidden=true]"),
        cut: ![...line.children, ...line.querySelectorAll(".fpr-repo > *")].every((x) => inside(x.getBoundingClientRect(), box) && (x.scrollWidth <= x.clientWidth + 1 || !x.clientWidth)) || line.scrollWidth > line.clientWidth + 1 || !inside(box, card),
        ref: line.querySelector(".fpr-ref").getClientRects().length > 0,
        icons: [...document.querySelectorAll(".fpp-live .fpr-util > *")].every((x) => { const r = x.getBoundingClientRect(); return inside(r, card) && (r.left >= box.right - 1 || r.right <= box.left + 1); }),
      };
    })()`;
    for (const [surface, state, words] of [
      ["thread", "github", "acme/atlas"],
      ["mobile", "github", "acme/atlas"],
      ["inbox", "github", "acme/atlas"],
      ["card", "github", "acme/atlas"],
      ["card", "github-ready", "northwind/courier"],
      ["inbox", "github-ready", "northwind/courier"],
      ["card", "gitlab-open", "platform/infra/deploy-tools"],
      ["inbox", "gitlab-open", "platform/infra/deploy-tools"],
      ["mobile", "gitlab", "platform/infra/deploy-tools"],
      ["thread", "gitlab", "deploy-tools"],
    ]) {
      await open(finger, { surface, state });
      assert.equal(await finger.run(said), words, `${surface} ${state}`);
      assert.deepEqual(await finger.run(LAB_AUDIT), [], `${surface} ${state}: no hole where the owner was`);
      if (surface !== "inbox" && surface !== "card") continue;
      // In an ask, whose repository it is is part of the question: drawn, wrapped where it must, cut nowhere.
      assert.deepEqual(await finger.run(whole), { owner: true, cut: false, ref: true, icons: true }, `${surface} ${state}`);
    }
    // Narrower still, and right to left: the same.
    for (const width of [320, 360]) {
      await finger.frame({ ...FRAMES.phone, width });
      for (const surface of ["inbox", "card"]) {
        await open(finger, { surface, state: "gitlab-open" });
        await finger.run(`(document.documentElement.dir = "rtl", true)`);
        await sleep(100);
        assert.equal(await finger.run(said), "platform/infra/deploy-tools", `${surface} ${width}`);
        assert.deepEqual(await finger.run(whole), { owner: true, cut: false, ref: true, icons: true }, `${surface} ${width}`);
      }
    }
    await finger.frame(FRAMES.phone);
    await open(finger, { surface: "thread", state: "gitlab" });
    // The audit sees such a hole when there is one: its room kept, its words gone.
    await finger.run(`(document.querySelector(".fpr-repo").style.width = "110px", true)`);
    assert.deepEqual(await finger.run(LAB_AUDIT), ["a hole in the first line"]);
    await finger.run(`(document.querySelector(".fpr-repo").style.width = "", true)`);
    // Turned on its side there is room for it again; back upright there is not.
    await finger.frame({ ...FRAMES.phone, width: 844, height: 390 });
    assert.equal(await until(finger, `${said} === "platform/infra/deploy-tools"`), true);
    await finger.frame(FRAMES.phone);
    assert.equal(await until(finger, `${said} === "deploy-tools"`), true);
    assert.equal(await finger.run(`document.querySelector(".fpr-repo").title`), "platform/infra/deploy-tools", "whole to whoever asks");
  });

  test("too narrow for one line, the solid button takes one of its own and the rest share the next, every edge on the bar's", async () => {
    const lines = `(() => { const bar = document.querySelector(".fpr-bar-row"), box = bar.getBoundingClientRect(), by = {}; for (const b of bar.children) { const r = b.getBoundingClientRect(); (by[Math.round(r.top)] ??= []).push({ words: b.textContent.trim(), l: Math.round(r.left - box.left), r: Math.round(box.right - r.right) }); } return Object.values(by); })()`;
    const words = (at) => at.map((line) => line.map((b) => b.words));
    const flush = (at) => at.every((line) => line[0].l === 0 && line.at(-1).r === 0);
    for (const [frame, at, says] of [
      ["phone", { surface: "card", state: "github" }, [["Squash & merge"], ["Request changes", "Decline"]]],
      ["phone", { surface: "inbox", state: "github" }, [["Squash & merge"], ["Request changes", "Decline"]]],
      ["phone", { surface: "inbox", state: "github", intent: "approve" }, [["Approve"], ["Request changes", "Decline"]]],
      ["phone", { surface: "mobile", state: "github" }, [["Approve"], ["Request changes", "Squash & merge"]]],
      ["phone", { surface: "mobile", state: "github-ready" }, [["Squash & merge"], ["Approve", "Request changes"]]],
      ["phone", { surface: "mobile", state: "gitlab" }, [["Approve", "Request changes"]]],
    ]) {
      await finger.frame(FRAMES[frame]);
      await open(finger, at);
      const drawn = await finger.run(lines);
      assert.deepEqual(words(drawn), says, J(at));
      assert.ok(flush(drawn), `${J(at)}: ${J(drawn)}`);
    }
    await finger.frame(FRAMES.tablet);
    await open(finger, { surface: "card", state: "github" });
    assert.deepEqual(words(await finger.run(lines)), [["Squash & merge", "Request changes", "Decline"]], "a tablet: one line");
  });
});
