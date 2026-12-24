// A Wiki doc holding wide blocks (a many-column table like the "Live Leaderboard" the owner read on an iPhone, a long
// fenced code block, a callout with a table in it, a list with a table in it), last written by someone with a long
// name, never makes the doc's pane scroll sideways. Each wide block scrolls inside its own box, and the summary, the
// "Needs review" paths, the rule and the headings stay put at the pane's gutter, even with a table scrolled. The long
// name is cut short in place: in the phone's "About this doc" Changed row (the overflow found on the owner's live doc:
// that row's one-line name grew the section's implicit grid track to its full width), in the overview's About, and in
// History's rows, where the time and the chevron stay whole. The editor's Split and Preview keep to the column too.
// Checked at a phone's 390x844 and an iPad's 834x1194 with a finger and a computer's 1440x900 with a mouse, in Ink and
// Paper; with the pane's own `overflow-x: hidden` lifted for the measure, so the doc is seen to fit by its grid tracks,
// not clipped to fit.
// WIKI_WIDE_SHOTS=<folder> keeps pictures for looking at by eye (10): the doc at each size in Ink and Paper, the
// phone's About this doc at the doc's end, and the iPad's History with v1 open.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRead = (hub, name, args) => JSON.parse(execFileSync(HUB, ["read", name, JSON.stringify(args), "--data", hub]).toString()).result;
const step = (what) => console.log(`step: ${what}`);
const q = JSON.stringify;
const SHOTS = process.env.WIKI_WIDE_SHOTS ? resolve(process.env.WIKI_WIDE_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const OPEN = "evals/live-leaderboard";
const OPEN_TITLE = "Live Leaderboard";
/** The doc's last writer, named as on the owner's live doc: far wider than a phone's 358px column on one line. */
const LONG_NAME = "Model Evals Coordinator: GPT-6.3-Astra & Gemini Helium (hill-climb ledger keeper)";
const WATCHED = ["pill/bench/hivebench/suites/long-horizon-refactor/fixtures/expected-output.json", "pill/bench/hivebench/arms/gemini-led-gate-with-parallel-step-two-and-three.toml"];

const ROWS = [
  ["1", "long-horizon-refactor", "gemini-led-gate-parallel", "workhorse", "claude-opus-5-5", "92.4", "+6.1", "job_01MAA1XX82XX4S2A3DWK1RE6DE"],
  ["2", "cross-crate-migration", "express-tier-zero", "workhorse", "claude-opus-5-5", "88.0", "+3.7", "job_01MAA1Z1K2617M7100HW4D41Q6"],
  ["3", "ui-quality-gate-sweep", "four-layer-ui-gate", "computer-use", "gpt-6.1-terra", "84.9", "+1.2", "job_01MAA168V1ZF774835A8JCP7SN"],
  ["4", "flaky-test-triage", "baseline-serial-six-hop", "reviewer", "claude-opus-5-5", "79.3", "-0.4", "job_01M97EWDP5QCEZDEZM20FGYDE2"],
];
const table = (cols, rows) => [`| ${cols.join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map((c, i) => (i === 7 ? `\`${c}\`` : c)).join(" | ")} |`)].join("\n");
const COLS = ["Rank", "Suite", "Arm", "Implementer", "Model", "Score", "Δ vs base", "Run"];
const BODY = [
  "How every arm of the bench is doing on its suites right now, newest run first. Scores are the median of three runs on the same revision.",
  "---",
  "## Standings",
  table(COLS, ROWS),
  "## Reproduce a run",
  "```sh\npill bench run --suite long-horizon-refactor --arm gemini-led-gate-parallel --implementer workhorse --model claude-opus-5-5 --runs 3 --revision 056d6e0 --report out/leaderboard.json\n```",
  `> [!NOTE] Ties\n> When two arms tie, the one with fewer reviewer hops ranks first.\n>\n> ${table(COLS.slice(0, 6), ROWS.slice(0, 2).map((r) => r.slice(0, 6))).split("\n").join("\n> ")}`,
  `- Suites under watch\n\n  ${table(COLS, ROWS.slice(2)).split("\n").join("\n  ")}`,
  "## Notes",
  "The leaderboard is rewritten after every bench wave; earlier standings are in this doc's history.",
].join("\n\n");

/** The sub-wiki's overview, by the same writer: a wide table in it too. */
const OVERVIEW = "evals/index";
const OVERVIEW_BODY = ["Every bench suite and arm we run, and where their standings live.", table(COLS, ROWS.slice(0, 2))].join("\n\n");

function seed(hub, project) {
  const o = hubCmd(hub, "wiki.write", { project, slug: OVERVIEW, title: "Evals", summary: "The bench's suites and arms", body: OVERVIEW_BODY, expected_version: 0, change_summary: "New page" });
  assert.equal(o.ok, true, q(o));
  const w = hubCmd(hub, "wiki.write", { project, slug: OPEN, title: OPEN_TITLE, summary: "Every bench arm's standing, live", body: BODY, watch_paths: ["pill/bench/hivebench/"], expected_version: 0, change_summary: "New page" });
  assert.equal(w.ok, true, q(w));
  const c = hubCmd(hub, "wiki.check_watch_paths", { project, paths: WATCHED });
  assert.equal(c.ok, true, q(c));
  const by = hubRead(hub, "wiki.read", { project, slug: OPEN })?.page?.updated_by;
  assert.equal(by?.kind, "member", `written by a member: ${q(by)}`);
  const r = hubCmd(hub, "member.rename", { member: by.member, name: LONG_NAME });
  assert.equal(r.ok, true, q(r));
}

/** Two frames after every finite animation. */
const settle = (app) =>
  app.run(
    `Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`,
  );

const READY = `document.getElementById('wk-dt')?.textContent === ${q(OPEN_TITLE)} && document.querySelectorAll('.wk .wk-pane .wk-body .pz-tw').length >= 3 && !!document.querySelector('.wk .wk-pane .wk-paths') && !!document.querySelector('.wk .wk-pane [data-markdown=code-block] pre') && (!document.querySelector('.wk.wk-ph') || (document.querySelector('.wk .wk-pane .wk-about')?.textContent ?? '').includes(${q(LONG_NAME)}))`;

/** In the page: whether `el` sits in a line under `root` that is cut short with an ellipsis (the line's own box is not). */
const CUT_SHORT = `const cutShort = (el, root) => {
  for (let at = el.parentElement; at && at !== root; at = at.parentElement) {
    const s = getComputedStyle(at);
    if (s.textOverflow === 'ellipsis' && s.overflowX !== 'visible') return true;
  }
  return false;
};`;

/**
 * How the doc holds side to side. With the pane's `overflow-x` set to `auto` for the measure (its stylesheet's
 * `hidden` is a fallback only): the pane, the doc, its body and the page each no wider than itself; every part of the
 * doc that is not inside a box that scrolls on its own (a table's, a code block's, a diagram's) inside the pane's
 * content box; each table box inside the doc and the widest scrolling; the words at the pane's gutter.
 */
const MEASURE = `(() => {
  ${CUT_SHORT}
  const pane = document.querySelector('.wk .wk-pane');
  const doc = pane.querySelector('.wk-doc'), body = doc.querySelector('.wk-body'), read = pane.querySelector('.wk-read');
  const was = pane.style.overflowX;
  pane.style.overflowX = 'auto';
  const R = (e) => e.getBoundingClientRect();
  const cs = getComputedStyle(pane);
  const pb = R(pane);
  const inner = { left: pb.left + pane.clientLeft + parseFloat(cs.paddingLeft), right: pb.left + pane.clientLeft + pane.clientWidth - parseFloat(cs.paddingRight) };
  const SCROLLERS = '.pz-tw, [data-markdown=code-block] pre, .wk-mmd-x, .wk-blk-src';
  const out = [];
  for (const el of doc.querySelectorAll('*')) {
    const s = el.parentElement?.closest(SCROLLERS);
    if (s && doc.contains(s)) continue;
    // A box clipped away for a screen reader (the shared \`.sr\`: clip-path inset(50%)) draws nothing, as layout-lint holds.
    if (el.closest('.sr') || getComputedStyle(el).clipPath === 'inset(50%)') continue;
    // Words inside a line cut short with an ellipsis are drawn only as far as that line's box, which is measured itself.
    if (cutShort(el, doc)) continue;
    const b = R(el);
    if (!b.width && !b.height) continue;
    if (b.right > inner.right + 1 || b.left < inner.left - 1) out.push(el.tagName.toLowerCase() + '.' + [...el.classList].join('.') + ' ' + Math.round(b.left) + '..' + Math.round(b.right));
  }
  const tws = [...body.querySelectorAll('.pz-tw')].map((t) => ({ sw: t.scrollWidth, cw: t.clientWidth, left: R(t).left, right: R(t).right }));
  const pres = [...body.querySelectorAll('[data-markdown=code-block] pre')].map((p) => ({ sw: p.scrollWidth, cw: p.clientWidth, right: R(p).right }));
  const firstP = body.querySelector('.wk-md p, .wk-md [data-markdown=p]') ?? body.querySelector('.wk-md');
  const hr = body.querySelector('hr, [data-markdown=hr], [data-markdown=thematic-break]');
  const ab = doc.querySelector('.wk-about');
  const changed = ab ? [...ab.querySelectorAll('dl>div')].find((d) => d.querySelector('dt')?.textContent === 'Changed')?.querySelector('dd') : null;
  const about = ab ? { sw: ab.scrollWidth, cw: ab.clientWidth, right: R(ab).right, dl: { sw: ab.querySelector('dl').scrollWidth, cw: ab.querySelector('dl').clientWidth, right: R(ab.querySelector('dl')).right }, dd: changed ? { sw: changed.scrollWidth, cw: changed.clientWidth, right: R(changed).right, text: changed.textContent } : null } : null;
  const m = {
    gutter: parseFloat(cs.paddingLeft),
    inner,
    pane: { sw: pane.scrollWidth, cw: pane.clientWidth, scrollLeft: pane.scrollLeft },
    read: { sw: read.scrollWidth, cw: read.clientWidth },
    doc: { sw: doc.scrollWidth, cw: doc.clientWidth, left: R(doc).left, right: R(doc).right },
    body: { sw: body.scrollWidth, cw: body.clientWidth, right: R(body).right },
    page: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth },
    paths: R(pane.querySelector('.wk-paths')).right,
    p: firstP ? R(firstP).left : null,
    hr: hr ? { left: R(hr).left, right: R(hr).right } : null,
    tws, pres, about, out: out.slice(0, 12),
  };
  pane.style.overflowX = was;
  m.styled = getComputedStyle(pane).overflowX;
  return m;
})()`;

function assertFits(m, where) {
  const say = (what) => `${where}: ${what} ${q(m)}`;
  assert.ok(m.pane.sw <= m.pane.cw, say(`the pane does not scroll sideways, its fallback lifted: ${m.pane.sw} > ${m.pane.cw}`));
  assert.ok(m.read.sw <= m.read.cw, say("the reading grid no wider than itself"));
  assert.ok(m.doc.sw <= m.doc.cw, say(`the doc no wider than itself: ${m.doc.sw} > ${m.doc.cw}`));
  assert.ok(m.body.sw <= m.body.cw, say(`the doc's body no wider than itself: ${m.body.sw} > ${m.body.cw}`));
  assert.ok(m.page.sw <= m.page.cw, say(`the page no wider than the screen: ${m.page.sw} > ${m.page.cw}`));
  assert.ok(m.doc.right <= m.inner.right + 1 && m.body.right <= m.inner.right + 1, say("the doc and its body inside the pane's gutter"));
  assert.deepEqual(m.out, [], say("every part outside a scrolling box sits inside the pane's gutter"));
  assert.ok(m.paths <= m.inner.right + 1, say("the Needs review paths inside the gutter"));
  assert.ok(m.tws.length >= 3, say("three tables"));
  for (const t of m.tws) assert.ok(t.left >= m.doc.left - 1 && t.right <= m.doc.right + 1, say(`a table box inside the doc: ${t.left}..${t.right}`));
  assert.ok(m.tws[0].sw > m.tws[0].cw, say(`the standings table scrolls inside its own box: ${m.tws[0].sw} / ${m.tws[0].cw}`));
  for (const p of m.pres) assert.ok(p.right <= m.doc.right + 1, say("a code block inside the doc"));
  assert.ok(m.pres[0].sw > m.pres[0].cw, say("the long command scrolls inside its own block"));
  assert.ok(m.p !== null && Math.abs(m.p - m.doc.left) <= 1, say("the summary at the doc's left edge"));
  assert.ok(m.doc.left >= m.inner.left - 1, say("the doc starts at or after the pane's gutter"));
  assert.ok(m.hr && m.hr.right <= m.inner.right + 1, say("the rule inside the gutter"));
  if (m.about) {
    assert.ok(m.about.right <= m.doc.right + 1 && m.about.sw <= m.about.cw, say("About this doc inside the doc"));
    assert.ok(m.about.dl.cw <= m.doc.cw && m.about.dl.sw <= m.about.dl.cw && m.about.dl.right <= m.doc.right + 1, say("its rows no wider than the doc"));
    assert.ok(m.about.dd, say("a Changed row"));
    assert.ok(m.about.dd.text.includes(LONG_NAME), say("the Changed row names the long writer"));
    assert.ok(m.about.dd.right <= m.doc.right + 1 && m.about.dd.cw <= m.doc.cw, say("the Changed value inside the doc"));
    assert.ok(m.about.dd.sw > m.about.dd.cw, say(`the long name cut short in place (an ellipsis), not widening the page: ${m.about.dd.sw} / ${m.about.dd.cw}`));
  }
  // Last: the doc fits by its own tracks (above, with the fallback lifted); the pane's clip is a fallback only.
  assert.equal(m.styled, "hidden", say("the pane's fallback: overflow-x hidden"));
}

const SCROLLERS = ".pz-tw, [data-markdown=code-block] pre, .wk-mmd-x, .wk-blk-src";
/**
 * Any screen of the pane (History open, the overview, the editor) side to side, its fallback lifted: the pane, `root`
 * and the page no wider than themselves, every part of `root` outside a box that scrolls on its own inside the pane's
 * gutter, and the editor's preview no wider than itself.
 */
const FIT = (root) => `(() => {
  ${CUT_SHORT}
  const pane = document.querySelector('.wk .wk-pane'), doc = pane?.querySelector(${q(root)});
  if (!pane || !doc) return null;
  const was = pane.style.overflowX;
  pane.style.overflowX = 'auto';
  const R = (e) => e.getBoundingClientRect();
  const cs = getComputedStyle(pane), pb = R(pane);
  const inner = { left: pb.left + pane.clientLeft + parseFloat(cs.paddingLeft), right: pb.left + pane.clientLeft + pane.clientWidth - parseFloat(cs.paddingRight) };
  const out = [];
  for (const el of doc.querySelectorAll('*')) {
    const s = el.parentElement?.closest(${q(SCROLLERS)});
    if (s && doc.contains(s)) continue;
    // A box clipped away for a screen reader (the shared \`.sr\`: clip-path inset(50%)) draws nothing, as layout-lint holds.
    if (el.closest('.sr') || getComputedStyle(el).clipPath === 'inset(50%)') continue;
    // Words inside a line cut short with an ellipsis are drawn only as far as that line's box, which is measured itself.
    if (cutShort(el, doc)) continue;
    const b = R(el);
    if (!b.width && !b.height) continue;
    if (b.right > inner.right + 1 || b.left < inner.left - 1) out.push(el.tagName.toLowerCase() + '.' + [...el.classList].join('.') + ' ' + Math.round(b.left) + '..' + Math.round(b.right));
  }
  const box = (e) => (e ? { sw: e.scrollWidth, cw: e.clientWidth, left: R(e).left, right: R(e).right } : null);
  const m = { inner, pane: box(pane), doc: box(doc), page: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }, pv: box(doc.querySelector('.wk-pv')), out: out.slice(0, 12) };
  pane.style.overflowX = was;
  return m;
})()`;

function assertFitsIn(m, where) {
  const say = (what) => `${where}: ${what} ${q(m)}`;
  assert.ok(m, `${where}: the screen is there`);
  assert.ok(m.pane.sw <= m.pane.cw, say(`the pane does not scroll sideways, its fallback lifted: ${m.pane.sw} > ${m.pane.cw}`));
  assert.ok(m.doc.sw <= m.doc.cw && m.doc.right <= m.inner.right + 1, say("the column no wider than itself, inside the gutter"));
  assert.ok(m.page.sw <= m.page.cw, say("the page no wider than the screen"));
  assert.deepEqual(m.out, [], say("every part outside a scrolling box sits inside the pane's gutter"));
  if (m.pv) assert.ok(m.pv.sw <= m.pv.cw, say("the preview does not scroll sideways"));
}

/** History's first row (v1 of the doc): its parts' boxes, the name shown, and the column it sits in. */
const HIST = `(() => {
  const doc = document.querySelector('.wk .wk-pane .wk-doc'), rev = doc?.querySelector('.wk-hist .wk-rev');
  if (!rev) return null;
  const R = (e) => e.getBoundingClientRect();
  const box = (e) => ({ sw: e.scrollWidth, cw: e.clientWidth, left: R(e).left, right: R(e).right, w: R(e).width });
  return { doc: box(doc), rev: box(rev), rc: box(rev.querySelector('.wk-rc')), rm: box(rev.querySelector('.wk-rm')), rw: box(rev.querySelector('.wk-rw')), time: box(rev.querySelector('.wk-rm>.num')), chv: box(rev.querySelector('.wk-chv')), name: rev.querySelector('.wk-rw').textContent };
})()`;

function assertHistory(h, where) {
  const say = (what) => `${where}: ${what} ${q(h)}`;
  assert.ok(h, `${where}: a History row`);
  assert.ok(h.name.includes(LONG_NAME), say("the row names the long writer"));
  assert.ok(h.rev.right <= h.doc.right + 1 && h.rev.left >= h.doc.left - 1, say("the row inside the doc"));
  assert.ok(h.rc.sw <= h.rc.cw && h.rc.w > 0, say("the change's summary whole"));
  assert.ok(h.rw.sw > h.rw.cw, say(`the long name cut short in place: ${h.rw.sw} / ${h.rw.cw}`));
  assert.ok(h.time.w > 0 && h.time.sw <= h.time.cw && h.time.left >= h.rm.left - 1 && h.time.right <= h.rm.right + 1, say("the time whole, in view"));
  assert.ok(h.rm.right <= h.rev.right + 1, say("who and when inside the row"));
  assert.ok(h.chv.w > 0 && h.chv.left >= h.rm.right - 1 && h.chv.right <= h.rev.right + 1, say("the chevron whole, after who and when"));
}

/** The kit's menu under the bar's More (a popover, or a sheet of rows on a phone): picks the item named `label`. */
async function more(app, label) {
  await app.until(`!!document.querySelector('.wk .wk-bar .wk-more')`);
  await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
  const L = `(m) => (m.querySelector('.u-menu-l')?.firstChild?.textContent ?? m.textContent).trim()`;
  await app.until(`[...document.querySelectorAll('.u-menu .u-menu-i')].some((m) => (${L})(m) === ${q(label)})`, 10_000);
  await app.run(`[...document.querySelectorAll('.u-menu .u-menu-i')].find((m) => (${L})(m) === ${q(label)}).click()`);
  await app.until(`!document.querySelector('.u-menu .u-menu-i')`, 10_000);
}

const VIEWS = [
  { name: "phone", width: 390, height: 844, finger: true, mobile: true },
  { name: "tablet", width: 834, height: 1194, finger: true, mobile: false },
  { name: "desktop", width: 1440, height: 900, finger: false, mobile: false },
];

for (const v of VIEWS) {
  test(`a wiki doc with wide tables and code at ${v.width}x${v.height} ${v.finger ? "with a finger" : "with a mouse"}: the pane never scrolls sideways, each wide block scrolls in its own box`, async (t) => {
    const app = await openApp({ ...(v.finger ? { width: v.width, height: v.height } : { hover: true }), signal: t.signal });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 0, mobile: v.mobile });
      if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const project = app.world.projects[0];
      seed(app.hub, project);
      for (const mode of ["ink", "paper"]) {
        step(`${v.name} ${mode}: the doc`);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${q(mode)}`, 30_000);
        if (v.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", slug: ${q(OPEN)} } })`);
        await app.until(READY, 20_000);
        await settle(app);
        if (v.finger) assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true, "a finger");
        const m = await app.run(MEASURE);
        console.log(`${v.name} ${mode}: ${q({ pane: m.pane, doc: [Math.round(m.doc.left), Math.round(m.doc.right), m.doc.sw, m.doc.cw], inner: [Math.round(m.inner.left), Math.round(m.inner.right)], tw0: m.tws[0], gutter: m.gutter })}`);
        assertFits(m, `${v.name} ${mode}`);
        if (v.name === "phone") {
          assert.ok(m.about, "a phone shows About this doc at the doc's foot");
          assert.equal(m.gutter, 16, "a phone's 16px gutter");
          assert.ok(Math.abs(m.doc.left - m.inner.left) <= 1 && Math.abs(m.p - m.inner.left) <= 1, `the words flush with the gutter: ${m.p} / ${m.inner.left}`);
        }
        if (SHOTS) await app.shot(join(SHOTS, `wiki-wide-${v.name}-${mode === "ink" ? "dark" : "light"}.png`));
        if (SHOTS && m.about) {
          await app.run(`(() => { const p = document.querySelector('.wk .wk-pane'); p.scrollTop = p.scrollHeight; return true; })()`);
          await settle(app);
          await app.shot(join(SHOTS, `wiki-wide-${v.name}-${mode === "ink" ? "dark" : "light"}-about.png`));
          await app.run(`document.querySelector('.wk .wk-pane').scrollTop = 0`);
          await settle(app);
        }

        step(`${v.name} ${mode}: the standings table scrolled, the words held at the gutter`);
        const scrolled = await app.run(`(() => { const t = document.querySelector('.wk .wk-pane .wk-body .pz-tw'); t.scrollLeft = 200; return t.scrollLeft; })()`);
        assert.ok(scrolled > 0, `the table scrolls when asked: ${scrolled}`);
        await settle(app);
        const after = await app.run(MEASURE);
        assert.equal(after.pane.scrollLeft, 0, "the pane stays put as the table scrolls");
        assert.equal(await app.run(`document.querySelector('.wk .wk-pane').scrollLeft`), 0, "and with its fallback on");
        assert.equal(after.p, m.p, "the summary does not move");
        assert.deepEqual(after.hr, m.hr, "nor the rule");
        assertFits(after, `${v.name} ${mode} scrolled`);
        await app.run(`document.querySelector('.wk .wk-pane .wk-body .pz-tw').scrollLeft = 0`);

        step(`${v.name} ${mode}: History, the long name cut short, the time and chevron whole; v1 opened`);
        await more(app, "History");
        await app.until(`!!document.querySelector('.wk .wk-hist .wk-rev .wk-rw') && (document.querySelector('.wk .wk-hist .wk-rw')?.textContent ?? '').includes(${q(LONG_NAME)})`, 15_000);
        await settle(app);
        assertHistory(await app.run(HIST), `${v.name} ${mode} History`);
        assertFitsIn(await app.run(FIT(".wk-doc")), `${v.name} ${mode} History`);
        await app.run(`document.querySelector('.wk .wk-hist .wk-rev').click()`);
        await app.until(`document.querySelectorAll('.wk .wk-hist .wk-old .pz-tw').length >= 3`, 15_000);
        await settle(app);
        assertHistory(await app.run(HIST), `${v.name} ${mode} History, v1 open`);
        assertFitsIn(await app.run(FIT(".wk-doc")), `${v.name} ${mode} History, v1 open`);
        if (SHOTS && v.name === "tablet") {
          await app.run(`document.querySelector('.wk .wk-hist').scrollIntoView({ block: 'start' })`);
          await settle(app);
          await app.shot(join(SHOTS, `wiki-wide-${v.name}-${mode === "ink" ? "dark" : "light"}-history.png`));
        }
        await more(app, "Hide history");
        await app.until(`!document.querySelector('.wk .wk-hist')`, 10_000);

        if (v.name !== "phone") {
          for (const shown of ["split", "preview"]) {
            step(`${v.name} ${mode}: the editor's ${shown}, the wide table in the column`);
            if (!(await app.run(`!!document.querySelector('.wk .wk-ed')`))) {
              await app.run(`document.querySelector('.wk .wk-bar .wk-edit').click()`);
              await app.until(`!!document.querySelector('.wk .wk-ed .wk-mdf')`, 10_000);
            }
            const can = await app.run(`(() => { const b = document.querySelector('.wk .wk-ed .wk-seg .wk-sg[data-mode=${shown}]'); if (!b) return false; b.click(); return true; })()`);
            if (!can) {
              console.log(`${v.name} ${mode}: no ${shown} here`);
              continue;
            }
            await app.until(`document.querySelector('.wk .wk-ed .wk-mdf')?.dataset.mode === ${q(shown)} && document.querySelectorAll('.wk .wk-ed .wk-pv .pz-tw').length >= 3`, 10_000);
            await settle(app);
            assertFitsIn(await app.run(FIT(".wk-ed")), `${v.name} ${mode} editor ${shown}`);
          }
          await app.run(`[...document.querySelectorAll('.wk .wk-ed button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
          await app.until(`!document.querySelector('.wk .wk-ed')`, 10_000);

          step(`${v.name} ${mode}: the overview's About, the long name cut short`);
          await app.run(`__pill.go({ project: ${q(project)}, screen: { kind: "wiki", folder: "evals" } })`);
          await app.until(`!!document.querySelector('.wk .wk-pane .wk-doc.wk-ov')`, 15_000);
          await more(app, "About the overview");
          await app.until(`(document.querySelector('.wk .wk-pane .wk-about')?.textContent ?? '').includes(${q(LONG_NAME)})`, 10_000);
          await settle(app);
          const fit = await app.run(FIT(".wk-doc"));
          assertFitsIn(fit, `${v.name} ${mode} overview About`);
          const dd = await app.run(`(() => { const d = [...document.querySelectorAll('.wk .wk-pane .wk-about dl>div')].find((x) => x.querySelector('dt')?.textContent === 'Changed')?.querySelector('dd'); return d ? { sw: d.scrollWidth, cw: d.clientWidth, right: d.getBoundingClientRect().right } : null; })()`);
          assert.ok(dd && dd.right <= fit.doc.right + 1, `${v.name} ${mode}: the overview's Changed value inside the doc ${q(dd)}`);
          // A computer's 760px column holds the name whole; an iPad's narrower one cuts it short in place.
          if (v.name === "tablet") assert.ok(dd.sw > dd.cw, `${v.name} ${mode}: the long name cut short in place ${q(dd)}`);
          else assert.ok(dd.sw <= dd.cw || dd.right <= fit.doc.right + 1, `${v.name} ${mode}: the name whole, or cut short in place ${q(dd)}`);
          await more(app, "Hide About the overview");
        }
      }
    } finally {
      await app.close();
    }
  });
}
