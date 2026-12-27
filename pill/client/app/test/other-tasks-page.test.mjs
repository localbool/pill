// A project's "Other" (Wave UUX-OTHER-1): its tasks in no outcome, listed on a page of their own as an outcome's are
// (`#/p/<project>/o/other`, a task open in it `#/p/<project>/o/other/i/<item>`), entered from the project page's
// "Other" row (once "Not in an outcome", which opened the board). The pure parts first (the address, Back from it, the
// screen's key, its check-ins, where every caller opens a task in no outcome), then the page itself on a hub and a
// headless Chrome: wide with a mouse, a tablet and a phone by touch, in ink and paper, each saving its pictures to
// PILL_SHOTS when it is set (the Step 3 visual audit).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const source = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const live = !!process.env.CHROME;
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** `route.ts` with what it reads of the page stood in for. */
async function loadRoute() {
  const g = globalThis;
  const keep = { location: g.location, window: g.window, history: g.history };
  g.location = { hash: "" };
  g.history = { state: null, replaceState() {}, pushState() {}, back() {}, go() {} };
  g.window = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
  try {
    return await load("route", { "./sync": "const the = () => ({ view() {} }); const warm = () => {};" });
  } finally {
    Object.assign(g, keep);
  }
}

// ------------------------------------------------------------------ the pure parts

test("Other's address: an outcome screen of its own, read and written back, and never an outcome's id", async () => {
  const R = await loadRoute();
  assert.equal(R.OTHER_OUTCOME, "other");
  assert.equal(R.isOtherOutcome("other"), true);
  for (const id of ["out_1", "", null, undefined, "Other", "others"]) assert.equal(R.isOtherOutcome(id), false, J(id));
  for (const [hash, place] of [
    ["#/p/prj_a/o/other", { project: "prj_a", screen: { kind: "outcome", id: "other" } }],
    ["#/p/prj_a/o/other/i/itm_1", { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } }],
  ]) {
    assert.deepEqual(R.parseHash(hash), place, hash);
    assert.equal(R.hashOf(place), hash, `${hash} written back`);
  }
});

test("taskPlace: a task opens on its outcome's page, or on its project's Other when it is in none", async () => {
  const R = await loadRoute();
  assert.deepEqual(R.taskPlace("prj_a", "itm_1", "out_1"), { project: "prj_a", screen: { kind: "outcome", id: "out_1", item: "itm_1" } });
  assert.deepEqual(R.taskPlace(null, "itm_1", "out_1"), { project: null, screen: { kind: "outcome", id: "out_1", item: "itm_1" } }, "an outcome's task opens with or without its project");
  assert.deepEqual(R.taskPlace("prj_a", "itm_1", null), { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } });
  assert.deepEqual(R.taskPlace("prj_a", "itm_1"), { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } });
  assert.deepEqual(R.taskPlace("prj_a", "itm_1", ""), { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } });
  assert.equal(R.taskPlace(null, "itm_1", null), null, "in no outcome and no project: nowhere to list it");
  assert.equal(R.taskPlace("", "itm_1", ""), null);
  assert.equal(R.taskPlace("prj_a", "", "out_1"), null, "no task: nothing to open");
});

test("taskRefPlace: a reference opens a task straight away only once its row is held; unread, it is asked of the hub (never Other for want of its outcome)", async () => {
  const R = await loadRoute();
  assert.equal(R.taskRefPlace("prj_a", "itm_1", null), null, "a closed or never-synced task: asked of the hub by id first");
  assert.equal(R.taskRefPlace("prj_a", "itm_1", undefined), null);
  assert.deepEqual(R.taskRefPlace("prj_a", "itm_1", { outcome: "out_1" }), { project: "prj_a", screen: { kind: "outcome", id: "out_1", item: "itm_1" } });
  assert.deepEqual(R.taskRefPlace("prj_a", "itm_1", { outcome: undefined }), { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } }, "held, in no outcome: Other");
  assert.deepEqual(R.taskRefPlace("prj_a", "itm_1", {}), { project: "prj_a", screen: { kind: "outcome", id: "other", item: "itm_1" } });
  assert.deepEqual(R.taskRefPlace(null, "itm_1", {}), { project: null, screen: { kind: "none" } }, "held, in no outcome and no project: Home");
});

test("Back from Other: up to its project's page; from a task in it, up to Other; real outcomes as they were", async () => {
  const R = await loadRoute();
  const P = (project, screen) => ({ project, screen });
  assert.deepEqual(R.parentOf(P("prj_a", { kind: "outcome", id: "other" })), P("prj_a", { kind: "none" }), "a deep-linked Other steps up to the project");
  assert.deepEqual(R.parentOf(P("prj_a", { kind: "outcome", id: "other", item: "itm_1" })), P("prj_a", { kind: "outcome", id: "other" }));
  assert.deepEqual(R.parentOf(P(null, { kind: "outcome", id: "other" })), P(null, { kind: "none" }), "no project: Home above it");
  assert.deepEqual(R.parentOf(P("prj_a", { kind: "outcome", id: "out_1" })), P("prj_a", { kind: "none" }), "an outcome steps up to its project (#31374)");
  assert.deepEqual(R.parentOf(P("prj_a", { kind: "outcome", id: "out_1", item: "itm_1" })), P("prj_a", { kind: "outcome", id: "out_1" }));
});

test("outcomeKey: Other is keyed on its project (another project's Other opens afresh); an outcome on its id alone", async () => {
  const R = await loadRoute();
  assert.notEqual(R.outcomeKey("prj_a", "other"), R.outcomeKey("prj_b", "other"));
  assert.equal(R.outcomeKey("prj_a", "out_1"), R.outcomeKey("prj_b", "out_1"), "a real outcome is never drawn again for a project change alone");
  assert.equal(R.outcomeKey(null, "out_1"), R.outcomeKey("prj_a", "out_1"));
  assert.notEqual(R.outcomeKey("prj_a", "other"), R.outcomeKey("prj_a", "out_1"));
  // The screen reads its id back from the key.
  for (const [p, id] of [["prj_a", "other"], [null, "other"], ["prj_a", "out_1"]]) {
    const k = R.outcomeKey(p, id);
    assert.equal(k.slice(k.indexOf("\u0001") + 1), id);
  }
});

test("asks/lead names Other as the address does (it keeps its own copy to stay pure)", async () => {
  const [R, L] = await Promise.all([loadRoute(), load("asks/lead")]);
  const to = L.linkedTask({ item: "itm_a", project: "prj_a" }, { id: "itm_a", project: "prj_a" });
  assert.equal(to.screen.id, R.OTHER_OUTCOME);
  assert.deepEqual(to, R.taskPlace("prj_a", "itm_a", null), "the same place taskPlace gives");
});

test("workersForOther: the check-ins on the project's tasks in no outcome, never an outcome's or the project's", async () => {
  const { workersForOther } = await load("thread/hive-activity");
  const worker = (id, rev, scope, more = {}) => ({ id, project: "prj_a", role: "rol_hive", state: "warm", created_rev: rev, origin: { kind: "hub", why: "Hive check-in", hidden: true, ...(scope ? { scope } : {}) }, ...more });
  const rows = [
    worker("thr_loose", 1, { kind: "item", item: "itm_loose" }),
    worker("thr_loose_closed", 2, { kind: "item", item: "itm_closed" }),
    worker("thr_in_outcome", 3, { kind: "item", item: "itm_in" }, { outcomes: ["out_1"] }),
    worker("thr_outcome", 4, { kind: "outcome", outcome: "out_1" }),
    worker("thr_project", 5, { kind: "project", project: "prj_a" }),
    worker("thr_legacy", 6, undefined),
    { id: "thr_member", project: "prj_a", created_rev: 7, origin: { kind: "member" } },
  ];
  assert.deepEqual(workersForOther(rows, new Set(["itm_loose", "itm_closed"])).map((r) => r.id), ["thr_loose_closed", "thr_loose"], "newest first");
  assert.deepEqual(workersForOther(rows, new Set()), []);
});

test("wiring: the project's row is Other and opens it; Other asks the hub for no outcome named `other`; every caller opens a loose task on Other", () => {
  const project = source("project/Project.tsx");
  assert.doesNotMatch(project, /Not in an outcome/);
  assert.match(project, /<OutcomeRow name="Other" t=\{other\(\)\} onOpen=\{\(\) => open\(OTHER_OUTCOME\)\} \/>/);
  assert.doesNotMatch(project, /kind: "board"/, "the row no longer opens the board");
  assert.match(project, /usePage\("items", \(\) => \(itemsPageNoOutcome\(\) && hubOtherCount\(\) !== 0 \? \{ project: props\.id, noOutcome: true \} : null\), \{ pages: 4 \}\)/, "Other's own pages, unless the hub counts none (null, not said, still reads them)");

  const outcome = source("outcome/Outcome.tsx");
  assert.match(outcome, /if \(isOther\(\)\) return itemsPageNoOutcome\(\) \? \{ project: p, noOutcome: true \} : \{ project: p \};\s*return real\(\) \? \{ project: p, outcome: props\.id \} : null;/, "Other pages its own tasks, or (an older hub) the project's; never `outcome: \"other\"` (nor an id the hub cannot parse)");
  assert.match(outcome, /untrack\(isOther\) \? \{ pages: 4, held: otherOwed \} : \{ held: own \}/);
  assert.match(outcome, /const real = \(\) => !isOther\(\) && isOutcomeId\(props\.id\);/);
  assert.match(outcome, /useRow\("outcome", \(\) => \(real\(\) \? props\.id : null\)\)/, "no outcome row is asked for Other");
  assert.match(outcome, /: \{ project: project\(\), screen: \{ kind: "none" \} \}\);/, "with nothing behind it, the phone's Back goes up to the project");
  assert.match(outcome, /const toUp = \(\) => void goBack\(upPlace\(\)\);/, "origin first, then up, through goBack");
  assert.doesNotMatch(outcome, /setDrawer/, "no Back to a drawer");
  assert.match(outcome, /workersForOther\(/);

  // The screen and its project are set together (M1): a thread still loading never pairs with the next project.
  const app = source("App.tsx");
  assert.match(app, /<Show when=\{outcomeKey\(shownProject\(\), \(shown\(\) as \{ id: string \}\)\.id\)\} keyed>/);
  assert.match(app, /return \{ shown: \(\) => view\(\)\.screen, shownProject: \(\) => view\(\)\.project, underInbox: \(\) => view\(\)\.under \};/);
  for (const f of ["search/Search.tsx", "attach/entities.ts", "outcome/Task.tsx", "views/ViewScreen.tsx"]) assert.match(source(f), /taskPlace\(/, `${f} opens a task through taskPlace`);
  // A reference chip (P2-2): straight away only with the row held, else read from the hub by id.
  const sent = source("attach/Sent.tsx");
  assert.match(sent, /const to = taskRefPlace\(project, r\.id, local\);\s*if \(to\) go\(to\);\s*else void openEntity\("item", r\.id\);/);
  assert.match(sent, /open\(props\.r, localOf\(kind\(\), item\(\), thread\(\), outcome\(\)\)\)/);
  assert.match(sent, /const row = kind === "item" \? item : kind === "thread" \? thread : kind === "outcome" \? outcome : null;\s*if \(!row\) return null;/, "no row held: null, never an outcome-less row");
  // Narrow, the open task's header carries the task's menu; wide, the outcome's (P2-3).
  assert.match(outcome, /<TaskMenu id=\{opened\(\)!\} class="omb tbm" \/>\s*\{outcomeMenu\("tam"\)\}/);
  assert.match(source("design/copy-id.css"), /\.s10e \.lh>:is\(\.tac,\.tam\)\{display:none\}\s*@container mn \(min-width:600px\)\{\s*\.s10e \.lh>:is\(\.tbc,\.tbm\)\{display:none\}\s*\.s10e \.lh>:is\(\.tac,\.tam\)\{display:grid\}/);
  // The sidebar's Other row (every surface's way in, a phone's drawer too): the hub's count, else (an older hub, and
  // only then) what the device's copy holds; never a page read.
  const sb = source("shell/Sidebar.tsx");
  const outs = sb.slice(sb.indexOf("function Outcomes("), sb.indexOf("function ProjectHead("));
  assert.match(outs, /const hubOtherCount = useOtherItemCount\(\(\) => props\.project\);/);
  assert.match(outs, /hubOtherCount\(\) === null \? \{ kind: "item", where: \{ project: props\.project, outcome: null, state \} \} : null/);
  assert.match(outs, /useList\(\(\) => otherHeld\("open"\)\);\s*const otherLater = useList\(\(\) => otherHeld\("later"\)\);/);
  assert.match(outs, /const otherCount = \(\) => hubOtherCount\(\) \?\? otherOpen\(\)\.length \+ otherLater\(\)\.length;/);
  assert.doesNotMatch(outs, /usePage\("items"/, "the always-drawn sidebar reads no task pages");
  assert.match(outs, /other: otherCount\(\)/, "Other keeps the Outcomes half for a project with no outcome");
  assert.match(outs, /onClick=\{\(\) => go\(\{ project: props\.project, screen: \{ kind: "outcome", id: OTHER_OUTCOME \} \}\)\}/, "to Other itself, never the project's own screen (a phone's drawer)");
  assert.match(source("asks/lead.ts"), /const OTHER = "other";/);
});

test("cross-surface: no shell outside the web app hard-codes the old row or an outcome-only task address", () => {
  // `test-vectors/` is skipped: it is the web app's own link contract (`#/o/<out>/i/<item>` is what its widget router
  // writes for a project-less task link, `widget-snapshot.test.mjs`), shared for iOS and Android to check against.
  const roots = [resolve(here, "../../../mobile"), resolve(here, "../../../desktop")];
  let out = "";
  for (const root of roots) {
    try {
      out += execFileSync("grep", ["-rIl", "--exclude-dir=node_modules", "--exclude-dir=target", "--exclude-dir=dist", "--exclude-dir=test-vectors", "-e", "Not in an outcome", "-e", "/o/out_", root], { encoding: "utf8" });
    } catch (e) {
      if (e.status !== 1) throw e; // 1: nothing found.
    }
  }
  assert.equal(out.trim(), "", out);
});

// ------------------------------------------------------------------ the page, on a hub and a headless Chrome

const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const must = (hub, name, args) => {
  const r = cmd(hub, name, args);
  assert.ok(r.ok !== false && !r.error, `${name}: ${J(r).slice(0, 400)}`);
  return r;
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/**
 * The lean seed's project with tasks in no outcome: one in progress (a thread claims it), queued ones, one stuck (Hive
 * opens a hidden check-in on it), one closed; one in an outcome beside them that Other never lists; and a second
 * project with a task of its own in no outcome.
 */
function seed(app) {
  const base = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
  assert.ok(base, "the lean seed's outcome");
  const project = base.project;
  const file = (title, more = {}, p = project) => must(app.hub, "item.file", { project: p, title, closes_on: { kind: "manual" }, ...more }).result.output.item;
  const moving = file("Tidy the release notes");
  const caller = rows(app.hub, "thread").find((t) => t.project === project && !t.origin?.hidden && t.state !== "archived");
  assert.ok(caller, "a thread of the project");
  must(app.hub, "item.claim", { item: moving, thread: caller.id, lease: 3_600_000 });
  const queued = ["Rename the staging bucket", "Answer the support inbox", "Rotate the build key"].map((t) => file(t));
  const stuck = file("Renew the domain");
  must(app.hub, "item.stuck", { item: stuck, reason: "The registrar has not answered." });
  must(app.hub, "item.close", { item: file("Archive last year's invoices"), proof: { kind: "manual", note: "done" } });
  const inOutcome = file("A task in the outcome", { outcome: base.id });
  const second = madeId(must(app.hub, "project.create", { name: "Second project" }));
  assert.ok(second, "a second project");
  const secondTask = file("A loose task in the second project", {}, second);
  return { project, outcome: base.id, moving, queued, stuck, inOutcome, second, secondTask };
}

const SURFACES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

async function at(app, { width, height, finger }, mode, hash = "#/") {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}${hash}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}

/** The project page's rows: name, whether it has a copy, its height, and where its count stands. */
const projectRows = `[...document.querySelectorAll('.main .gl-ro')].map((li) => {
  const b = li.querySelector(':scope > .gl-oc');
  return { name: b.querySelector('.gl-on').textContent.trim(), copy: !!li.querySelector('.cpr'), h: Math.round(b.getBoundingClientRect().height), count: b.querySelector('.gl-of') ? Math.round(b.querySelector('.gl-of').getBoundingClientRect().left) : null };
})`;
const otherRow = `[...document.querySelectorAll('.main .gl-ro > .gl-oc')].find((b) => b.querySelector('.gl-on')?.textContent.trim() === 'Other')`;
/** The sidebar's (a phone's drawer's) "Other N" row: its words. */
const sideOther = `[...document.querySelectorAll('.col .row .one')].find((e) => /^Other [0-9]+$/.test(e.textContent.trim()))`;
const shown = (sel) => `(() => { const e = document.querySelector(${J(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'; })()`;
/** Opens a menu, reads its items' words and shuts it by Escape inside it (copy-id.test.mjs's way). */
const menuWords = (trigger) => `(async () => {
  document.querySelector(${J(trigger)}).click();
  await new Promise((r) => setTimeout(r, 300));
  const words = [...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].map((m) => m.textContent.trim());
  const open = document.querySelector('[data-slot=menu-content]:popover-open');
  (open?.contains(document.activeElement) ? document.activeElement : open)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await new Promise((r) => setTimeout(r, 200));
  return words;
})()`;
const titles = `[...document.querySelectorAll('.main .ar.ot .l1')].map((e) => e.textContent.trim())`;
const openGroups = `(async () => {
  for (const b of document.querySelectorAll('.main .gp .fw[aria-expanded=false], .main .wg > .fold[aria-expanded=false]')) { b.click(); await new Promise((r) => setTimeout(r, 30)); }
  return true;
})()`;
const heading = (phone) => `document.querySelector(${J(phone ? ".main .pgh h1.tt" : ".main .mh h1.tt")})?.textContent.trim()`;
const shot = async (app, name) => {
  if (!SHOTS) return;
  await new Promise((r) => setTimeout(r, 250));
  await app.shot(join(SHOTS, `${name}.png`));
};

for (const surface of SURFACES) {
  const phone = surface.width <= 600;
  test(`${surface.name} (${surface.width}x${surface.height}, ${surface.finger ? "touch" : "mouse"}): the project's Other row opens Other, its tasks in no outcome, a task open in it, and Back`, { skip: !live && "CHROME is not set" }, async (t) => {
    const app = await openApp({ width: surface.width, height: surface.height, hover: !surface.finger, signal: t.signal });
    try {
      const s = seed(app);
      for (const [mode, look] of MODES) {
        const tag = `${surface.name}-${look}`;
        await at(app, surface, mode);
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "none" } })`);
        if (!phone) {
          // The project page: "Other", no copy on it, its count in the others' column, a finger's 44px by touch.
          await app.until(`!!(${otherRow})`, 15_000);
          const pr = await app.run(projectRows);
          assert.ok(!pr.some((r) => r.name === "Not in an outcome"), J(pr));
          const other = pr.find((r) => r.name === "Other");
          assert.ok(other && !other.copy, `Other has no Copy ID: ${J(pr)}`);
          // An outcome with nothing open says no count.
          assert.ok(other.count !== null && pr.every((r) => r.count === null || Math.abs(r.count - other.count) <= 1), `the columns line up: ${J(pr)}`);
          if (surface.finger) assert.ok(other.h >= 44, `a finger's 44px: ${J(other)}`);
          // The sidebar's Other row beside the outcomes, with its count.
          await app.until(`!!(${sideOther})`, 15_000);
          await shot(app, `${tag}-project`);
          // Other: opened from its row, at its own address, never the board.
          await app.run(`(${otherRow}).click()`);
        } else {
          // A phone draws a project's own screen as its drawer (the sidebar's column), not the project page: its Other
          // row, under the outcomes, opens Other itself.
          await app.until(`!!document.querySelector('.scr.side .col') && !!(${sideOther})`, 15_000);
          await shot(app, `${tag}-project`);
          await app.run(`(${sideOther}).closest('button').click()`);
        }
        await app.until(`location.hash === ${J(`#/p/${s.project}/o/other`)}`, 10_000);
        await app.until(`${heading(phone)} === 'Other'`, 15_000);
        await app.until(`document.querySelectorAll('.main .oc-ng .gp').length > 0`, 15_000);
        await app.run(openGroups);
        await app.until(`${titles}.includes('Rename the staging bucket') && ${titles}.includes('Renew the domain')`, 15_000);
        const listed = await app.run(titles);
        assert.ok(listed.includes("Tidy the release notes"), `in progress: ${J(listed)}`);
        assert.ok(!listed.includes("A task in the outcome"), "a task in an outcome is never Other's");
        assert.ok(!listed.includes("A loose task in the second project"), "nor another project's");
        const chrome = await app.run(`(() => ({
          outcomeCopy: [...document.querySelectorAll('.main .cpi, .main .omc')].filter((e) => e.getClientRects().length && /outcome/i.test(e.getAttribute('aria-label') ?? '')).length,
          more: !!document.querySelector('.main .omb'),
          statement: !!document.querySelector('.main .stm'),
          parts: !!document.querySelector('.main .pfl'),
          // On a phone Find folds behind its icon in the bar (Direction A): the icon carries the field's name.
          find: (document.querySelector('.main .srch input') ?? document.querySelector('.main .pgh .oc-fb'))?.getAttribute('aria-label') ?? null,
          counts: [...document.querySelectorAll('.main .cnt li')].map((li) => li.textContent.trim()),
          groups: [...document.querySelectorAll('.main .gp .fw .one')].map((e) => e.textContent.trim().replace(/\\s+\\d[\\d,]*$/, '')),
          dock: !!document.querySelector('.u-dock'),
        }))()`);
        assert.deepEqual([chrome.outcomeCopy, chrome.more, chrome.statement, chrome.parts], [0, false, false, false], `nothing of an outcome's own: ${J(chrome)}`);
        assert.equal(chrome.find, "Find in Other");
        assert.ok(chrome.counts.some((c) => c.startsWith("In progress")), J(chrome));
        assert.ok(["In progress", "Queued", "Waiting"].every((g) => chrome.groups.includes(g)), J(chrome));
        if (phone) assert.equal(chrome.dock, true, "the phone's dock stays under Other");
        // The check-in Hive opened on the stuck task, under the groups.
        await app.until(`!!document.querySelector('.main .u-fold.tkci')`, 30_000);
        // Closed: the closed task in no outcome.
        await app.until(`!!document.querySelector('#og-closed-h .fw')`, 15_000);
        await app.run(`document.querySelector('#og-closed-h .fw[aria-expanded=false]')?.click(); true`);
        await app.until(`${titles}.includes("Archive last year's invoices")`, 10_000);
        await app.run(`window.scrollTo(0, 0); document.querySelector('.main')?.scrollTo?.(0, 0); true`);
        await shot(app, `${tag}-other-list`);

        // A task open in Other: its address, its panel, its own copy and menu (Move to the outcome among it).
        const row = `document.querySelector('.main .ar.ot[data-item=${J(s.queued[0])}]')`;
        await app.run(`${row}.click()`);
        await app.until(`location.hash === ${J(`#/p/${s.project}/o/other/i/${s.queued[0]}`)}`, 10_000);
        await app.until(`document.querySelector('.main .itm .itt')?.textContent === 'Rename the staging bucket'`, 15_000);
        if (phone) assert.equal(await app.run(`document.querySelector('.main .pgh .ib')?.getAttribute('aria-label')`), "Back to Other");
        else {
          // Beside the sidebar's own Back (`.sh-back`), the task's header has none of its own (#38479).
          assert.equal(await app.run(`!!document.querySelector('.main .mh .bk')`), false, "no second Back beside the sidebar's");
          assert.equal(await app.run(`document.querySelector('.app.r27 > .sh > .sh-back')?.getAttribute('aria-label')`), "Back to Other");
        }
        assert.equal(await app.run(`[...document.querySelectorAll('.main .cpi, .main .omc')].filter((e) => e.getClientRects().length && /outcome/i.test(e.getAttribute('aria-label') ?? '')).length`), 0, "no outcome copy beside the task");
        if (!phone) {
          // Narrow (a tablet's 550px pane), the header is the task's: its menu is there, Move to the outcome in it; wide,
          // the task panel's own header has it, and the narrow one is away.
          const narrow = await app.run(`document.querySelector('.main').getBoundingClientRect().width < 600`);
          assert.equal(narrow, surface.name === "tablet", `the pane is narrow on a tablet alone`);
          assert.equal(await app.run(shown(".main .lh > .tbm")), narrow, "the narrow header's task menu");
          assert.equal(await app.run(`!!document.querySelector('.main .lh > .tam')`), false, "no outcome menu on Other");
          const words = await app.run(menuWords(narrow ? ".main .lh > .tbm [aria-label='Task menu']" : ".main .itm .ih [aria-label='Task menu']"));
          assert.ok(words.includes("Move to Companion app v1"), `the task menu moves it into an outcome: ${J(words)}`);
          if (narrow && surface.finger) {
            // Drawn at its neighbours' 32px, as the header's copy is, with a finger's 44px target around it.
            const t = await app.run(`(() => { const b = document.querySelector('.main .lh > .tbm [aria-label="Task menu"]'); const r = b.getBoundingClientRect(), a = getComputedStyle(b, '::before'); return { w: Math.max(r.width, parseFloat(a.width) || 0), h: Math.max(r.height, parseFloat(a.height) || 0) }; })()`);
            assert.ok(t.w >= 44 && t.h >= 44, `a finger's 44px target: ${J(t)}`);
          }
        }
        await shot(app, `${tag}-other-task`);
        // Closing the task goes back to Other.
        if (phone) await app.run(`document.querySelector('.main .pgh .ib').click()`);
        else await app.run(`document.querySelector('.app.r27 > .sh > .sh-back').click()`);
        await app.until(`location.hash === ${J(`#/p/${s.project}/o/other`)}`, 10_000);

        // The phone's header Back from Other, deep-linked (nothing it was opened from): the project's own screen, which a
        // phone draws as its drawer. (Wider, Back is the system's and the edge swipe's: `parentOf`, above.)
        if (phone) {
          await at(app, surface, mode, `#/p/${s.project}/o/other`);
          await app.until(`${heading(phone)} === 'Other'`, 15_000);
          await app.run(`document.querySelector('.main .pgh .ib[aria-label^="Back"]').click()`);
          await app.until(`location.hash === ${J(`#/p/${s.project}/`)} || location.hash === ${J(`#/p/${s.project}`)}`, 10_000);
          await app.until(`!!document.querySelector('.scr.side .col')`, 10_000);
        }

        // Another project's Other: drawn afresh with its own tasks.
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: "other" } })`);
        await app.until(`${heading(phone)} === 'Other'`, 15_000);
        await app.run(`__pill.go({ project: ${J(s.second)}, screen: { kind: "outcome", id: "other" } })`);
        await app.until(`location.hash === ${J(`#/p/${s.second}/o/other`)}`, 10_000);
        await app.run(openGroups);
        await app.until(`${titles}.includes('A loose task in the second project')`, 15_000);
        assert.ok(!(await app.run(titles)).includes("Rename the staging bucket"), "the first project's tasks are gone");

        // A project with no outcome and a task in none: its Outcomes half is drawn for its Other row.
        if (!surface.finger || phone) {
          await app.run(`__pill.go({ project: ${J(s.second)}, screen: { kind: "none" } })`);
          await app.until(`(${sideOther})?.textContent.trim() === 'Other 1'`, 15_000);
        }

        // A real outcome keeps everything of its own.
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
        await app.until(`${heading(phone)} === 'Companion app v1'`, 15_000);
        await app.until(`!!document.querySelector('.main .omb')`, 10_000);
        assert.equal(await app.run(`[...document.querySelectorAll('.main .omc')].filter((e) => e.getClientRects().length).length > 0`), true, "the outcome's own copy");
        if (!phone) {
          // A real outcome's task open: narrow, the task's menu in the header and the outcome's away; wide, the reverse.
          await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)}, item: ${J(s.inOutcome)} } })`);
          await app.until(`document.querySelector('.main .itm .itt')?.textContent === 'A task in the outcome'`, 15_000);
          const narrow = surface.name === "tablet";
          assert.equal(await app.run(shown(".main .lh > .tbm")), narrow, "the task's menu, narrow");
          assert.equal(await app.run(shown(".main .lh > .tam")), !narrow, "the outcome's menu, wide");
          await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(s.outcome)} } })`);
          await app.until(`!!document.querySelector('.main .mh .omb')`, 10_000);
        }
        assert.equal(await app.run(`(document.querySelector('.main .srch input') ?? document.querySelector('.main .pgh .oc-fb'))?.getAttribute('aria-label')`), "Find in outcome");
      }
    } finally {
      await app.close();
    }
  });
}

test("Search opens a task in an outcome on its outcome's page and one in none on its project's Other, the task open in each (M2)", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const s = seed(app);
    await at(app, SURFACES[0], "ink");
    await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('.main .gl-ro')`, 15_000);
    const find = async (q, title) => {
      await app.run(`document.querySelector('.srw .pal, .srw .srp') || window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
      await app.until(`!!document.querySelector('.srw input[aria-label=Search]')`, 10_000);
      await app.run(`(() => { const i = document.querySelector('.srw input[aria-label=Search]'); i.focus(); i.select(); })()`);
      await app.send("Input.insertText", { text: q });
      const hit = `[...document.querySelectorAll('.srw [data-cat=tasks] [role=option]')].find((o) => o.textContent.includes(${J(title)}))`;
      await app.until(`!!(${hit})`, 10_000);
      await app.run(`(${hit}).click()`);
      await app.until(`!document.querySelector('.srw input[aria-label=Search]')`, 10_000);
    };
    await find("A task in the outcome", "A task in the outcome");
    await app.until(`location.hash === ${J(`#/p/${s.project}/o/${s.outcome}/i/${s.inOutcome}`)}`, 10_000);
    await find("Rename the staging", "Rename the staging bucket");
    await app.until(`location.hash === ${J(`#/p/${s.project}/o/other/i/${s.queued[0]}`)}`, 10_000);
    await app.until(`document.querySelector('.main .itm .itt')?.textContent === 'Rename the staging bucket'`, 15_000);
  } finally {
    await app.close();
  }
});
