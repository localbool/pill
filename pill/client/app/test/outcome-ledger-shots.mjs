// Pictures and geometry of the outcome and task detail as a structured ledger (Direction A, waves/active #31562), for
// the Step 3 visual audit (UI Quality Gate L2): a real hub and stand-in node, the lean seed plus one outcome seeded for
// every state the ledger draws (a claimed task with its helpers, one line of Markdown with code inside its bold, models
// named by their slugs, a stuck task, a queued one, one waiting on another, a closed one, and titles opening with codes).
//   Desktop 1440x900 (mouse): the outcome alone; the outcome beside its claimed task; beside the stuck task.
//   Tablet 834x1194 (finger, coarse): the outcome alone; its claimed task, which takes the pane alone under 600px of
//   pane (the outcome's strip goes with the list). 1194x834: the outcome beside its claimed task.
//   Phone 390x844 (finger, coarse): the outcome at the top; the lane strip narrowed to Waiting; Find open; a lane picked
//   that Find empties; the claimed task at its top and scrolled (the bar held still at the top, nothing under the status
//   bar); an outcome with a long title (the held bar two lines at most).
// Each picture's rows and task are measured too (#32528 v2): rows on their lane heading's edge, the second line apart
// from the title and quieter, a hairline between two tasks, closer under a heading than over the next; Find in the
// task's head, its code said once, the live run flat, Holder's words on the value column's edge.
// Each in Ink (dark) and Paper (light), PNG. The checks on each go to `facts.json`; any that fails is listed there and
// in the exit status (1), the pictures taken all the same.
// CHROME=… node test/outcome-ledger-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp, synced } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const rowId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "shots/outcome-ledger");
mkdirSync(out, { recursive: true });
const facts = [];
const failures = [];
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const only = (process.env.LEDGER_DEVICES ?? "desktop,tablet,tablet-wide,phone").split(",");

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "tablet-wide", width: 1194, height: 834, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => only.includes(d.name));

const TITLE = "Structured ledger rollout";
const LONG_TITLE = "Ship the structured ledger to every outcome and task screen on the phone, the tablet and the desktop, with the lanes, the live run and the facts in two columns";
const RUN = "[DUR-4] Hold the reconnect stall on rebase";
const STUCK = "[Durability IH-2 · inbox health chips] Settle the live chips";
const RUN2 = "Tighten the strip's words on the phone";
const LINE = "2. **Held Back — `IH-1` (`5b1887f669`):** Verified via `waves/merges #28845` and the merge train";
const STATEMENT = [
  "## Done means",
  "Every outcome and task reads as a ledger: the lanes at a glance, the live run first, the facts in two columns.",
  "",
  "- The phone's bar holds still over a hairline, and nothing scrolls up under the status bar.",
  "- The statement folds to a few lines so the tasks lead the screen.",
  "- Codes in titles read as badges; the words after them are the title.",
  "",
  "### Notes",
  "Each lane is a filter: a tap narrows the list to it, a tap again shows them all. Waiting opens when something is stuck.",
].join("\n");

function seed(app) {
  const hub = app.hub;
  const must = (name, args) => {
    const r = cmd(hub, name, args);
    if (r.ok === false || r.error) throw new Error(`${name}: ${J(r).slice(0, 300)}`);
    return r;
  };
  const base = rows(hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
  const project = base.project;
  must("outcome.create", { project, title: TITLE });
  const outcome = rows(hub, "outcome").find((o) => o.title === TITLE).id;
  must("outcome.state", { outcome, text: STATEMENT });
  must("outcome.create", { project, title: LONG_TITLE });
  const long = rows(hub, "outcome").find((o) => o.title === LONG_TITLE).id;
  const file = (title, extra = {}) => must("item.file", { project, outcome, title, closes_on: { kind: "manual" }, ...extra }).result.output.item;
  const steps = Array.from({ length: 8 }, (_, i) => `- Step ${i + 1}: re-run \`fleet.test.mjs\` and read the stall guard's log on the rebased branch.`).join("\n");
  const run = file(RUN, { body: `Rebase the reconnect stall fix on main and hold it until the merge train is green.\n\n${steps}` });
  const worker = rowId(must("thread.create", { project, title: "Ledger build", harness: "claude-code" }));
  must("item.claim", { item: run, thread: worker, lease: 3_600_000 });
  const helper = (title, parent) => rowId(must("thread.create", { project, title, harness: "claude-code", parent: { thread: parent, as: "helper" } }));
  const reviewer = helper("Reviewer pass", worker);
  const tester = helper("Phone layout check", worker);
  // A second task in progress, so two rows share a lane: the hairline between them, and their rhythm.
  const run2 = file(RUN2);
  const worker2 = rowId(must("thread.create", { project, title: "Ledger copy pass", harness: "claude-code" }));
  must("item.claim", { item: run2, thread: worker2, lease: 3_600_000 });
  const stuck = file(STUCK);
  must("item.stuck", { item: stuck, reason: "The staging hub refuses the migration until a fresh snapshot is taken." });
  file("Draft the release notes for the ledger", { holder: { kind: "agent" } });
  file("[MOBILITY-S3] Carry the composer draft across machines");
  const waits = file("Check the ledger on a real iPad");
  must("item.wait", { item: waits, on: [{ on: { kind: "item", item: run } }] });
  const done = file("[UX-7] Settle the strip's words");
  must("item.close", { item: done, proof: { kind: "manual", note: "Active, Queued, Waiting, Closed." } });
  const now = Date.now();
  const over = {
    [worker]: { state: "running", running_since: now - 6 * 60_000, turn: "trn_w", last_line: "Wiring the ledger", model: "claude-opus-5-5", effort: "high" },
    [reviewer]: { state: "running", running_since: now - 3 * 60_000, turn: "trn_r", last_line: LINE, model: "gemini-4-neon", effort: "high" },
    [tester]: { state: "warm", last_turn: { turn: "trn_t", how: "done", at: now - 60_000 }, last_line: "**Checked** the `tkf` rows at `390×844`", model: "gpt-6.1-terra" },
  };
  return { project, outcome, long, run, stuck, worker, reviewer, tester, over };
}

/** A thread's row with its state, model and latest line laid over it (`__over`), as subagent-cards.test.mjs does. */
const STAND_INS = (over) => `(() => {
  const p = __pill.the();
  if (window.__over) return true;
  const o = (window.__over = ${J(over)});
  const wrap = (kind, k, r) => (kind === 'thread' && r && o[k] ? { ...r, ...o[k] } : r);
  const row = p.row.bind(p); p.row = (kind, k) => wrap(kind, k, row(kind, k));
  const watchRow = p.watchRow.bind(p); p.watchRow = (kind, k, fn) => watchRow(kind, k, (r) => fn(wrap(kind, k, r)));
  return true;
})()`;

async function at(app, d, mode, s) {
  await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: d.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app')`, 30_000);
  await app.run(STAND_INS(s.over));
  for (const t of [s.worker, s.reviewer, s.tester]) await synced(app, t);
}

const go = (app, s, item, outcome = s.outcome) => app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "outcome", id: ${J(outcome)}${item ? `, item: ${J(item)}` : ""} } })`);

/** What one picture shows, measured. */
const MEASURE = `(() => {
  const vis = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0;
  const box = (e) => { if (!vis(e)) return null; const r = e.getBoundingClientRect(); return { t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
  const doc = document.documentElement;
  const strip = document.querySelector('.main .cnt.oc-strip');
  const cells = strip ? [...strip.querySelectorAll('.oc-cell')] : [];
  const panel = document.querySelector('.pn.it .itm.tkd') ?? document.querySelector('.main.s10e > .itm.tkd') ?? document.querySelector('.main .itm.tkd');
  const tkwo = panel?.querySelector(':scope > .tkwo');
  const tkf = panel?.querySelector(':scope > .tkf');
  const pgh = document.querySelector('.main.s10e > .pgh.wrh');
  const main = document.querySelector('.main.s10e');
  const inline = [...(panel?.querySelectorAll('.hb-l code') ?? [])].map((c) => c.textContent);
  const lines = [...(panel?.querySelectorAll('.hb-l') ?? [])].map((l) => l.textContent);
  const models = [...(panel?.querySelectorAll('.hb-n.tkn .hb-w .q') ?? [])].map((q) => q.textContent);
  const rowsCols = [...(tkf?.querySelectorAll(':scope > .tkfd') ?? [])].map((f) => getComputedStyle(f).gridTemplateColumns.split(' ').length);
  const facts = Object.fromEntries([...(tkf?.querySelectorAll(':scope > .tkfd') ?? [])].map((f) => [f.firstElementChild.textContent, f.lastElementChild.textContent]));
  const pghStyle = pgh ? getComputedStyle(pgh) : null;
  return {
    overflowX: doc.scrollWidth > doc.clientWidth + 1,
    mainOverflowX: !!main && main.scrollWidth > main.clientWidth + 1,
    listBeside: vis(document.querySelector('.main.s10e.tko > .sp > .pn.ls')),
    strip: vis(strip) ? { box: box(strip), cells: cells.map((c) => ({ k: c.querySelector('.oc-k')?.textContent, v: c.querySelector('.oc-v > b')?.textContent, flag: c.querySelector('.oc-flag')?.textContent ?? null, pressed: c.getAttribute('aria-pressed'), w: box(c)?.w ?? 0, h: box(c)?.h ?? 0 })) } : null,
    lanes: [...document.querySelectorAll('.main .gp .fw .one')].filter(vis).map((e) => e.textContent.trim()),
    rowCodes: [...document.querySelectorAll('.main .ar.ot .tk-code')].filter(vis).map((e) => e.textContent),
    // Each row's badge against the first line of the words after it: their vertical centres (P1-1, Review 2). Its
    // title's lines (the badge's parent box: \`.l1\`, or \`.tkt\` in a row with past threads) stay 20px each, so the badge
    // never makes line 1 taller (itm_01MA9GCN2G7CP5ZNZT2WYP50XV, WebKit). Beside its second line (a wide row), the
    // title's first line is level with it: \`l2\`, their tops and centres apart.
    rowLevel: [...document.querySelectorAll('.main .ar.ot .tk-code')].filter(vis).map((e) => {
      const b = e.getBoundingClientRect();
      let n = e.nextSibling;
      while (n && !(n.nodeType === 3 && n.textContent.trim())) n = n.nextSibling;
      if (!n) return { code: e.textContent, d: null };
      const r = document.createRange(); r.selectNodeContents(n);
      const line = r.getClientRects()[0];
      const cs = getComputedStyle(e);
      const r1 = (x) => Math.round(x * 10) / 10;
      const lb = e.parentElement.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(e.parentElement).lineHeight);
      const row = e.closest('.ar.ot');
      const l1 = row?.querySelector(':scope > .l1')?.getBoundingClientRect();
      const l2el = row?.querySelector(':scope > .l2');
      let l2 = null;
      const l2b = l2el?.getBoundingClientRect();
      // Side by side in either writing direction: the second line after the title's end edge (LTR) or before it (RTL).
      if (line && vis(l2el) && l1 && (l2b.left >= l1.right - 1 || l2b.right <= l1.left + 1)) {
        const w = document.createTreeWalker(l2el, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) });
        const t = w.nextNode();
        const tr = t ? (() => { const q = document.createRange(); q.selectNodeContents(t); return q.getClientRects()[0]; })() : null;
        if (tr) l2 = { top: r1(line.top - tr.top), mid: r1(line.top + line.height / 2 - (tr.top + tr.height / 2)) };
      }
      return {
        code: e.textContent,
        d: line ? r1(b.top + b.height / 2 - (line.top + line.height / 2)) : null,
        overflow: cs.overflowX, ellipsis: cs.textOverflow, align: cs.verticalAlign,
        lh, h: r1(lb.height), lines: r1(lb.height / lh), top: r1(b.top - lb.top), bottom: r1(b.bottom - (lb.top + lh)), l2,
      };
    }),
    stm: box(document.querySelector('.main .stm > .ltxb')),
    nil: [...document.querySelectorAll('.main p.nil')].filter(vis).map((e) => e.textContent),
    pager: vis(document.querySelector('.main .lk.pgm')),
    firstRow: box(document.querySelector('.main .ar.ot')),
    task: panel ? {
      title: panel.querySelector('.itt')?.textContent,
      code: panel.querySelector('.tkc .tk-code')?.textContent ?? null,
      // The live run's row: its harness's mark first, a chevron last (it opens the thread).
      runRow: (() => { const r = tkwo?.querySelector(':scope > .u-list .u-row'); if (!r) return null; const m = r.querySelector(':scope > .pg'); return { mark: box(m), chevron: vis(r.querySelector(':scope > .u-row-e > .u-row-c')), h: box(r)?.h ?? 0 }; })(),
      runFirst: !!tkwo && !!tkf && tkwo.getBoundingClientRect().top < tkf.getBoundingClientRect().top,
      tkwo: box(tkwo), tkf: box(tkf), rowsCols, facts, inline, lines, models,
      // Each fact's name and value on one line: their tops within 4px.
      factTops: [...(tkf?.querySelectorAll(':scope > .tkfd') ?? [])].map((f) => {
        // The first line of words in each, by its text's own box (never a wrapper's padding).
        const first = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) }); const n = w.nextNode(); if (!n) return null; const r = document.createRange(); r.selectNodeContents(n); const b = r.getClientRects()[0]; return b ? b.top + b.height / 2 : null; };
        const a = first(f.firstElementChild), v = first(f.lastElementChild);
        return a === null || v === null ? 0 : Math.round(Math.abs(v - a));
      }),
      shadow: [tkwo, tkf].filter(Boolean).map((e) => getComputedStyle(e).boxShadow),
    } : null,
    bar: pgh ? { box: box(pgh), main: box(main), position: pghStyle.position, bg: pghStyle.backgroundColor, border: pghStyle.borderBottomStyle + ' ' + pghStyle.borderBottomWidth, scrolled: main.scrollTop, barCode: pgh.querySelector('.tk-bar-code')?.textContent ?? null, h1: pgh.querySelector('h1')?.textContent ?? null, h1Box: box(pgh.querySelector('h1')), h1Tip: pgh.querySelector('h1')?.getAttribute('title') ?? null, find: pgh.querySelector('.oc-fb') ? { pressed: pgh.querySelector('.oc-fb').getAttribute('aria-pressed'), box: box(pgh.querySelector('.oc-fb')) } : null } : null,
    drawer: box(document.querySelector('.main .oc-srch-drawer')),
    ledger: (() => {
      // The task rows under their lanes (#32528 v2): each row's words on its lane heading's edge, who has it under the
      // title with room, the quiet colour of a stuck reason, the hairline between two rows, and more room over a
      // heading than under it.
      const T = (e) => { if (!e) return null; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) }); const n = w.nextNode(); if (!n) return null; const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects()[0] ?? null; };
      const quiet = getComputedStyle(document.querySelector('.main .oc-strip .oc-k') ?? document.body).color;
      const lis = [...document.querySelectorAll('.main .oc-ng .al > li.cpw')].filter((li) => vis(li.querySelector(':scope > .ar.ot')));
      const rows = lis.map((li) => {
        const ar = li.querySelector(':scope > .ar.ot'), l1 = ar.querySelector(':scope > .l1'), l2 = ar.querySelector(':scope > .l2');
        const head = li.closest('.gp').querySelector('.fw');
        const before = li.previousElementSibling ? getComputedStyle(li, '::before') : null;
        const st = ar.querySelector(':scope > .l2 .st');
        const bn = ar.querySelector(':scope > .bn');
        const a = l1.getBoundingClientRect(), b = vis(l2) ? l2.getBoundingClientRect() : null;
        return {
          title: l1.textContent.slice(0, 40),
          edge: Math.round((a.left - head.getBoundingClientRect().left) * 10) / 10,
          gap: b && b.top >= a.bottom - 1 ? Math.round(b.top - a.bottom) : null,
          st: st ? { color: getComputedStyle(st).color, quiet: getComputedStyle(st).color === quiet, title: getComputedStyle(l1).color } : null,
          bn: vis(bn) ? getComputedStyle(bn).color === quiet : null,
          rule: before ? { line: before.borderTopWidth + ' ' + before.borderTopStyle, at: Math.round((li.getBoundingClientRect().left + parseFloat(before.left) - head.getBoundingClientRect().left) * 10) / 10 } : null,
          h: Math.round(ar.getBoundingClientRect().height),
          fill: Math.round((ar.getBoundingClientRect().left - head.getBoundingClientRect().left) * 10) / 10,
        };
      });
      // Under each open lane's heading, and over the next lane's heading: text to text.
      const gps = [...document.querySelectorAll('.main .oc-ng:not(.ngc) > .gp')].filter(vis);
      const texts = (gp) => [...gp.querySelectorAll('.fw .one, .wg > .fold > span, .ar.ot > .l1, .ar.ot > .l2, .ar.ot > .bn, .ar.ot > .ax > *, .lk.sa')].filter(vis).map((e) => T(e) ?? e.getBoundingClientRect());
      const rhythm = gps.map((gp, n) => {
        const head = T(gp.querySelector('.fw .one'));
        // The first words under the heading, open: a wait's own heading (Stuck 1) or the first task's title.
        const below = texts(gp).filter((r) => r.top >= head.bottom - 1).map((r) => r.top);
        const under = below.length ? Math.round(Math.min(...below) - head.bottom) : null;
        const prev = n > 0 ? Math.max(...texts(gps[n - 1]).map((r) => r.bottom)) : null;
        return { lane: gp.querySelector('.fw .one').textContent.trim(), under, over: prev === null ? null : Math.round(head.top - prev) };
      });
      // Each heading's own target, at its bottom edge too, where the first task is pulled up under it (m1, #32899).
      // Under the app's own chrome (a phone's dock, its held bar) a point is not the page's: not measured there.
      const hit = (e, x, y) => { const at = document.elementFromPoint(x, y); return at?.closest('.main') ? at.closest('.fw, .wg > .fold') === e : null; };
      const heads = [...document.querySelectorAll('.main .oc-ng .fw, .main .oc-ng .wg > .fold')].filter(vis).map((e) => {
        const r = e.getBoundingClientRect(), x = r.left + Math.min(40, r.width / 2);
        const inView = r.top >= 0 && r.bottom <= innerHeight;
        const centre = inView ? hit(e, x, r.top + r.height / 2) : null, bottom = inView ? hit(e, x, r.bottom - 1) : null;
        return { name: e.textContent.trim().slice(0, 24), h: Math.round(r.height), centre: centre === null || bottom === null ? null : centre, bottom: centre === null || bottom === null ? null : bottom };
      });
      const strip = document.querySelector('.main .cnt.oc-strip');
      return { rows, rhythm, heads, stripRule: vis(strip) ? getComputedStyle(strip).backgroundImage.includes('linear-gradient') : null };
    })(),
    head: panel ? (() => {
      // The task's head and facts (#32528 v2): Find among the head's tools, one code on a phone, the live run flat
      // on a hairline, Holder's words on the value column's edge, who made it beside when.
      const T = (e) => { if (!e) return null; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT) }); const n = w.nextNode(); if (!n) return null; const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects()[0] ?? null; };
      const find = panel.querySelector('.tf-task');
      // Find takes its own taps (P1-1, #32899): the element at its centre is Find, when its centre is on screen and
      // not under the phone's held bar.
      const bar = document.querySelector('.main.s10e > .pgh.wrh');
      const findHit = vis(find) ? (() => { const r = find.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2; const under = bar ? bar.getBoundingClientRect().bottom : 0; if (!(cy > under && cy < innerHeight && cx > 0 && cx < innerWidth)) return null; const at = document.elementFromPoint(cx, cy); return at?.closest('.main') ? !!at.closest('.tf-task') : null; })() : null;
      const tw = tkwo ? getComputedStyle(tkwo) : null;
      const fact = (name) => [...(tkf?.querySelectorAll(':scope > .tkfd') ?? [])].find((f) => f.firstElementChild.textContent === name);
      const holder = fact('Holder'), closes = fact('Closes'), created = fact('Created');
      const chip = holder?.querySelector('.chip');
      const lead = chip ? [...chip.childNodes].map((n) => (n.nodeType === 3 ? (n.textContent.trim() ? T(chip) : null) : vis(n) ? n.getBoundingClientRect() : null)).find(Boolean) : null;
      const val = T(closes?.lastElementChild);
      const lr = created?.querySelector('.lr');
      const kids = [...(tkwo?.querySelectorAll(':scope > .hb-n.tkn > li') ?? [])].filter(vis).map((li) => {
        const b = li.querySelector(':scope > .hb-r .hb-w > b'), q = li.querySelector(':scope > .hb-r .hb-w > .q'), l = li.querySelector(':scope > .hb-l'), rt = li.querySelector(':scope > .hb-r > .rt');
        const bb = b?.getBoundingClientRect(), qb = vis(q) ? q.getBoundingClientRect() : null, lt = vis(l) ? T(l) : null, rb = vis(rt) ? rt.getBoundingClientRect() : null;
        const hit = (x, y) => !!x && !!y && Math.min(x.right, y.right) - Math.max(x.left, y.left) > 0.5 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 0.5;
        return { name: b?.textContent, lineEdge: lt && bb ? Math.round(lt.left - bb.left) : null, modelCut: q ? q.scrollWidth > q.clientWidth + 1 : null, modelOver: hit(qb, rb), rule: li.previousElementSibling ? getComputedStyle(li).borderTopWidth + ' ' + getComputedStyle(li).borderTopStyle : null };
      });
      return {
        find: find ? { inHead: !!find.closest('.ih'), inState: !!find.closest('.tkc'), shown: vis(find), hit: findHit } : null,
        codes: [...panel.querySelectorAll('.tk-code')].filter(vis).length,
        tkwo: tw && tkwo.querySelector(':scope > .u-list') ? { border: tw.borderLeftStyle + ' ' + tw.borderTopWidth + ' ' + tw.borderTopStyle, radius: tw.borderTopLeftRadius } : null,
        holder: lead && val ? { lead: Math.round(lead.left - val.left), clear: Math.round(chip.getBoundingClientRect().left - T(holder.firstElementChild).right) } : null,
        created: lr ? (() => { const a = T(lr.firstElementChild), q = lr.querySelector('.q').getBoundingClientRect(); return { gap: Math.round(q.left - a.right), level: Math.round(Math.abs(q.top - a.top)), text: lr.textContent }; })() : null,
        kids,
      };
    })() : null,
    title: box(panel?.querySelector('.itt') ?? document.querySelector('.main h1')),
  };
})()`;

function check(name, cond, detail) {
  if (!cond) failures.push(`${name}: ${typeof detail === "string" ? detail : J(detail).slice(0, 600)}`);
}

/** The device the pictures are of: a phone's rows are flush, every other's hang 8px for their fill. */
let dev = null;
/** What each device's pictures measured at least once (m4, #32899): a selector that stops matching fails loudly. */
let seen = {};
const saw = (k, n = 1) => (seen[k] = (seen[k] ?? 0) + n);

async function picture(app, file, m, extra = {}) {
  await wait(300);
  const f = { file, ...(await app.run(MEASURE)), ...extra };
  facts.push(f);
  await app.shot(join(out, `${file}.png`));
  check(`${file} no sideways scroll`, !f.overflowX && !f.mainOverflowX, f);
  checkLevel(file, f);
  checkLedger(file, f);
  checkHead(file, f);
  return f;
}

/** The task rows under their lanes (#32528 v2). */
function checkLedger(file, f) {
  const l = f.ledger;
  if (!l?.rows.length) return;
  const phone = dev?.name === "phone";
  saw("rows", l.rows.length);
  saw("rules", l.rows.filter((r) => r.rule).length);
  saw("rhythm", l.rhythm.filter((g) => g.under !== null).length);
  const tested = l.heads.filter((h) => h.centre !== null);
  saw("heads", tested.length);
  check(`${file} each heading takes its own taps, to its bottom edge`, tested.every((h) => h.centre && h.bottom), l.heads);
  if (dev?.finger) check(`${file} headings 44px under a finger`, l.heads.every((h) => h.h >= 44), l.heads);
  check(`${file} rows on their lane heading's edge`, l.rows.every((r) => Math.abs(r.edge) <= 1), l.rows.map((r) => [r.title, r.edge]));
  check(`${file} row fill ${phone ? "flush" : "hangs 8px"}`, l.rows.every((r) => Math.abs(r.fill - (phone ? 0 : -8)) <= 1), l.rows.map((r) => [r.title, r.fill]));
  check(`${file} room between a title and its second line`, l.rows.every((r) => r.gap === null || r.gap >= 4), l.rows.map((r) => [r.title, r.gap]));
  if (phone) check(`${file} second lines under their titles`, l.rows.some((r) => r.gap !== null), l.rows.map((r) => [r.title, r.gap]));
  check(`${file} stuck reasons in the second colour`, l.rows.every((r) => !r.st || (r.st.quiet && r.st.color !== r.st.title)), l.rows.map((r) => r.st));
  check(`${file} counts in the second colour`, l.rows.every((r) => r.bn !== false), l.rows.map((r) => [r.title, r.bn]));
  const rules = l.rows.filter((r) => r.rule);
  check(`${file} a hairline between two tasks, on the heading's edge`, rules.every((r) => r.rule.line === "1px solid" && Math.abs(r.rule.at) <= 1), rules.map((r) => r.rule));
  if (l.rhythm[0]?.lane === "In progress 2" && l.rhythm[0].under !== null) check(`${file} two tasks share a lane, a hairline between`, rules.length >= 1, l.rows.map((r) => r.rule));
  const tight = l.rhythm.flatMap((g, n) => (g.under !== null && l.rhythm[n + 1]?.over != null ? [[g.lane, g.under, l.rhythm[n + 1].over]] : []));
  check(`${file} closer under a heading than over the next`, tight.every(([, under, over]) => under < over), l.rhythm);
  if (f.strip) check(`${file} the strip on its hairline`, l.stripRule === true, l.stripRule);
}

/** The task's head and facts (#32528 v2). */
function checkHead(file, f) {
  const h = f.head;
  if (!h) return;
  const phone = dev?.name === "phone";
  saw("head");
  if (h.find) check(`${file} Find in the head, not the state line`, h.find.inHead && !h.find.inState && h.find.shown, h.find);
  if (h.find?.hit !== null && h.find?.hit !== undefined) {
    saw("findHit");
    check(`${file} a tap on Find is Find's`, h.find.hit === true, h.find);
  }
  if (h.tkwo) saw("tkwo");
  if (h.holder) saw("holder");
  if (h.created) saw("created");
  saw("kids", h.kids.length);
  check(`${file} the code said once`, h.codes === (phone ? 0 : 1), h.codes);
  if (h.tkwo) check(`${file} the live run flat on a hairline`, h.tkwo.border === "none 1px solid" && h.tkwo.radius === "0px", h.tkwo);
  if (h.holder) check(`${file} Holder's words on the value column's edge, clear of its name`, Math.abs(h.holder.lead) <= 2 && h.holder.clear >= 4, h.holder);
  if (h.created) check(`${file} who made it beside when`, h.created.gap >= 0 && h.created.gap <= 12 && h.created.level <= 3, h.created);
  check(`${file} each helper's line under its name`, h.kids.every((k) => k.lineEdge === null || Math.abs(k.lineEdge) <= 1), h.kids);
  check(`${file} a hairline between two helpers`, h.kids.every((k) => k.rule === null || k.rule === "1px solid"), h.kids);
  check(`${file} a helper's model clear of its state${phone ? ", never cut" : ""}`, h.kids.every((k) => !k.modelOver && (!phone || !k.modelCut)), h.kids);
}

function checkStrip(file, f, finger) {
  check(`${file} strip`, f.strip && f.strip.cells.length === 4, f.strip);
  if (!f.strip) return;
  check(`${file} strip words`, J(f.strip.cells.map((c) => c.k)) === J(["In progress", "Queued", "Waiting", "Closed"]), f.strip.cells);
  const ws = f.strip.cells.map((c) => c.w);
  check(`${file} strip even cells`, Math.max(...ws) - Math.min(...ws) <= 2, ws);
  check(`${file} strip stuck flag`, f.strip.cells[2].flag === "1 stuck", f.strip.cells[2]);
  if (finger) check(`${file} strip 44px cells`, f.strip.cells.every((c) => c.h >= 44), f.strip.cells);
}

/** Every coded row's badge level with its title's first line (±2px), clipped with an ellipsis, never a scroll box; set
 * on its line's top, never on its baseline (WebKit puts a clipped inline-block's baseline on its bottom edge). The badge sits
 * inside line 1 and never makes it taller: the title's box a whole number of its 20px lines. On a wide row the title's
 * first line is level with the second line beside it (±3px, tops and centres). */
function checkLevel(file, f) {
  if (!f.rowLevel?.length) return;
  check(`${file} row badges level with their titles`, f.rowLevel.every((r) => r.d !== null && Math.abs(r.d) <= 2 && r.overflow === "clip" && r.ellipsis === "ellipsis" && r.align === "top"), f.rowLevel);
  check(`${file} row badges inside line 1, never taller`, f.rowLevel.every((r) => r.d !== null && r.top >= -0.5 && r.bottom <= 0.5 && Math.abs(r.h - Math.round(r.lines) * r.lh) <= 1), f.rowLevel);
  // The checks above are relative to the title's line height: pin it at the badge's own 20px, so a cascade override
  // raising `.l1`/`.tkt` cannot slip the badge off centre while every relative check still passes.
  check(`${file} row titles on 20px lines, the badge's height`, f.rowLevel.every((r) => r.lh === 20), f.rowLevel.map((r) => r.lh));
  const wide = f.rowLevel.filter((r) => r.l2);
  check(`${file} wide rows' titles level with their second lines`, wide.every((r) => Math.abs(r.l2.top) <= 3 && Math.abs(r.l2.mid) <= 3), wide);
}

function checkTask(file, f) {
  const t = f.task;
  check(`${file} task drawn`, !!t, f);
  if (!t) return;
  check(`${file} title without its code`, t.title === "Hold the reconnect stall on rebase", t.title);
  check(`${file} code badge`, t.code === "DUR-4", t.code);
  check(`${file} live run before facts`, t.runFirst, t);
  check(`${file} two-column facts`, t.rowsCols.length > 0 && t.rowsCols.every((n) => n === 2), t.rowsCols);
  check(`${file} concise labels`, "Closes" in t.facts && !("Closes when" in t.facts), t.facts);
  check(`${file} inline code in bold`, t.inline.includes("IH-1") && t.inline.includes("5b1887f669"), t.inline);
  check(`${file} no markers`, t.lines.every((l) => !/\*\*|`/.test(l)), t.lines);
  check(`${file} model in words`, t.models.some((m) => m.startsWith("Gemini 4 Neon")) && !t.models.some((m) => /gemini-4-neon/.test(m)), t.models);
  check(`${file} flat panels`, t.shadow.every((s) => s === "none"), t.shadow);
  check(`${file} fact names beside their values`, t.factTops.every((d) => d <= 3), t.factTops);
  check(`${file} run row: harness mark and chevron`, t.runRow && t.runRow.mark && t.runRow.mark.w >= 16 && t.runRow.mark.w <= 20 && t.runRow.chevron, t.runRow);
}

async function device(d) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    dev = d;
    seen = {};
    const s = seed(app);
    for (const mode of ["ink", "paper"]) {
      const tag = `${d.name}-${d.width}x${d.height}-${mode === "ink" ? "dark" : "light"}`;
      await at(app, d, mode, s);
      if (d.name === "desktop") {
        await go(app, s);
        await app.until(`document.querySelector('.main h1')?.textContent === ${J(TITLE)} && document.querySelectorAll('.main .oc-cell').length === 4`, 20_000);
        const f = await picture(app, `${tag}-outcome`);
        checkStrip(`${tag}-outcome`, f, false);
        check(`${tag}-outcome lane order`, J(f.lanes.map((l) => l.replace(/\s*\d+$/, ""))) === J(["In progress", "Waiting", "Queued", "Closed"]), f.lanes);
        check(`${tag}-outcome row codes`, f.rowCodes.includes("DUR-4") && f.rowCodes.includes("IH-2"), f.rowCodes);
        check(`${tag}-outcome two tasks in progress`, f.lanes[0] === "In progress 2", f.lanes);
        check(`${tag}-outcome row badges measured`, f.rowLevel.length >= 2, f.rowLevel);
        check(`${tag}-outcome wide rows measured beside their second lines`, f.rowLevel.filter((r) => r.l2).length >= 2, f.rowLevel);
        check(`${tag}-outcome statement folded`, f.stm && f.stm.h >= 76 && f.stm.h <= 84, f.stm);
      }
      if (d.name === "tablet") {
        await go(app, s);
        await app.until(`document.querySelector('.main h1')?.textContent === ${J(TITLE)} && document.querySelectorAll('.main .oc-cell').length === 4`, 20_000);
        const f = await picture(app, `${tag}-outcome`);
        checkStrip(`${tag}-outcome`, f, true);
        check(`${tag}-outcome row badges measured`, f.rowLevel.length >= 2, f.rowLevel);
      }
      if (d.name !== "phone") {
        await go(app, s, s.run);
        await app.until(`!!document.querySelector('.pn.it .itm .tkwo .hb-n.tkn li')`, 25_000);
        await app.until(`[...document.querySelectorAll('.pn.it .hb-l code')].length >= 2`, 15_000).catch(() => {});
        const f = await picture(app, `${tag}-split-run`);
        // Beside the list, the strip is the list's; under 600px of pane the task is alone and the strip goes with it.
        if (f.listBeside) checkStrip(`${tag}-split-run`, f, d.finger);
        else check(`${tag}-split-run no strip over the task alone`, !f.strip, f.strip);
        if (d.name === "tablet") check(`${tag}-split-run the task alone`, !f.listBeside, f.listBeside);
        checkTask(`${tag}-split-run`, f);
        if (d.name === "desktop") {
          await go(app, s, s.stuck);
          await app.until(`document.querySelector('.pn.it .itm .itt')?.textContent === 'Settle the live chips'`, 20_000);
          const g = await picture(app, `${tag}-split-stuck`);
          check(`${tag}-split-stuck code`, g.task?.code === "IH-2", g.task);
          check(`${tag}-split-stuck nobody first`, g.task && !g.task.runFirst, g.task);
        }
        continue;
      }
      // The phone.
      await go(app, s);
      await app.until(`document.querySelector('.main h1')?.textContent === ${J(TITLE)} && document.querySelectorAll('.main .oc-cell').length === 4`, 20_000);
      const top = await picture(app, `${tag}-outcome`);
      checkStrip(`${tag}-outcome`, top, true);
      check(`${tag}-outcome row badges measured`, top.rowLevel.length >= 2, top.rowLevel);
      check(`${tag}-outcome sticky bar`, top.bar?.position === "sticky", top.bar);
      check(`${tag}-outcome two tasks in progress`, top.lanes[0] === "In progress 2", top.lanes);
      check(`${tag}-outcome find folded`, top.bar?.find?.pressed === "false" && top.bar.find.box.w >= 44 && top.bar.find.box.h >= 44 && !top.drawer, top.bar);
      check(`${tag}-outcome tasks above the fold`, top.firstRow && top.firstRow.t < d.height, top.firstRow);
      check(`${tag}-outcome statement folded`, top.stm && top.stm.h >= 76 && top.stm.h <= 84, top.stm);
      // The strip narrowed to Waiting, then every lane again.
      await app.run(`[...document.querySelectorAll('.main .oc-cell')][2].click()`);
      await app.until(`document.querySelectorAll('.main .oc-cell')[2]?.getAttribute('aria-pressed') === 'true'`, 5_000);
      const narrowed = await picture(app, `${tag}-outcome-waiting`);
      check(`${tag}-outcome-waiting one lane`, J(narrowed.lanes.map((l) => l.replace(/\s*\d+$/, ""))) === J(["Waiting"]), narrowed.lanes);
      await app.run(`[...document.querySelectorAll('.main .oc-cell')][2].click()`);
      await app.until(`document.querySelectorAll('.main .oc-cell')[2]?.getAttribute('aria-pressed') === 'false'`, 5_000);
      const back = await app.run(MEASURE);
      check(`${tag}-outcome every lane again`, back.lanes.length >= 3, back.lanes);
      // Find, opened from its icon: the field is drawn and focused inside the tap (iOS raises its keys only then).
      const focused = await app.run(`(() => { document.querySelector('.main .pgh .oc-fb').click(); return !!document.activeElement?.closest('.main .oc-srch-drawer'); })()`);
      check(`${tag}-outcome-find focused in the tap`, focused, "the drawer's field is not focused synchronously");
      await app.until(`!!document.querySelector('.main .oc-srch-drawer input')`, 5_000);
      await app.run(`(() => { const i = document.querySelector('.main .oc-srch-drawer input'); i.value = 'ledger'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const found = await picture(app, `${tag}-outcome-find`);
      check(`${tag}-outcome-find open`, found.bar?.find?.pressed === "true" && !!found.drawer, found);
      // Closed picked, then Find for words no task holds: the list says so, and the open tasks' pager is not drawn.
      await app.until(`document.querySelectorAll('.main .oc-cell')[3]?.disabled === false`, 15_000);
      await app.run(`[...document.querySelectorAll('.main .oc-cell')][3].click()`);
      await app.until(`document.querySelectorAll('.main .oc-cell')[3]?.getAttribute('aria-pressed') === 'true'`, 5_000);
      await app.run(`(() => { const i = document.querySelector('.main .oc-srch-drawer input'); i.value = 'zz no such task'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await wait(150);
      const none = await picture(app, `${tag}-outcome-lane-empty`);
      check(`${tag}-outcome-lane-empty says so`, J(none.nil) === J(["No matching tasks"]) && none.lanes.length === 0 && !none.pager, { nil: none.nil, lanes: none.lanes, pager: none.pager });
      await app.run(`[...document.querySelectorAll('.main .oc-cell')][3].click()`);
      // Escape closes Find and gives the focus back to its icon.
      const esc = await app.run(`(() => { const i = document.querySelector('.main .oc-srch-drawer input'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return { fb: document.activeElement?.classList.contains('oc-fb') ?? false }; })()`);
      await wait(100);
      const closedFind = await app.run(`({ drawer: !!document.querySelector('.main .oc-srch-drawer'), controls: document.querySelector('.main .pgh .oc-fb')?.getAttribute('aria-controls') ?? null, fb: document.activeElement?.classList.contains('oc-fb') ?? false })`);
      check(`${tag}-outcome-find escape`, esc.fb && !closedFind.drawer && closedFind.controls === null && closedFind.fb, { esc, closedFind });
      // The claimed task: its top, then scrolled.
      await go(app, s, s.run);
      await app.until(`!!document.querySelector('.main.s10e .itm .tkwo .hb-n.tkn li')`, 25_000);
      await app.until(`[...document.querySelectorAll('.main.s10e .hb-l code')].length >= 2`, 15_000).catch(() => {});
      const ttop = await picture(app, `${tag}-task-top`);
      checkTask(`${tag}-task-top`, ttop);
      check(`${tag}-task-top bar`, ttop.bar?.h1 === "Task" && ttop.bar?.barCode === "DUR-4", ttop.bar);
      // The brief opened, so the task runs past the screen; then scrolled.
      await app.run(`document.querySelector('.main.s10e .ibd > .ltxm[aria-expanded=false]')?.click()`);
      await wait(200);
      await app.run(`(() => { const m = document.querySelector('.main.s10e'); m.scrollTop = Math.min(360, m.scrollHeight - m.clientHeight); return m.scrollTop; })()`);
      const scrolled = await picture(app, `${tag}-task-scrolled`);
      const b = scrolled.bar;
      check(`${tag}-task-scrolled page scrolled`, b && b.scrolled > 40, b);
      check(`${tag}-task-scrolled bar held at the top`, b && Math.abs(b.box.t - b.main.t) <= 1, b);
      check(`${tag}-task-scrolled bar opaque`, b && !/rgba\(.*,\s*0(\.\d+)?\)$/.test(b.bg) && b.bg !== "transparent", b);
      check(`${tag}-task-scrolled hairline under the bar`, b && b.border === "solid 1px", b);
      check(`${tag}-task-scrolled title under the bar`, scrolled.title && scrolled.title.t < b.box.b, { title: scrolled.title, bar: b.box });
      const hit = await app.run(`(() => { const b = document.querySelector('.main.s10e > .pgh.wrh').getBoundingClientRect(); const e = document.elementFromPoint(innerWidth / 2, b.top + b.height / 2); return !!e?.closest('.pgh.wrh'); })()`);
      check(`${tag}-task-scrolled bar on top of what scrolls`, hit, "elementFromPoint under the bar is not the bar");
      // A long title: the held bar keeps two lines of it (26px each, 9px over them), the whole title its tooltip.
      await go(app, s, null, s.long);
      await app.until(`(document.querySelector('.main .pgh h1')?.textContent ?? '') === ${J(LONG_TITLE)}`, 20_000);
      const lt = await picture(app, `${tag}-outcome-long-title`);
      const h = lt.bar?.h1Box;
      check(`${tag}-outcome-long-title two lines`, h && h.h >= 2 * 26 + 9 - 1 && h.h <= 2 * 26 + 9 + 1 && lt.bar.box.h <= 96, lt.bar);
      check(`${tag}-outcome-long-title tooltip`, lt.bar?.h1Tip === LONG_TITLE, lt.bar?.h1Tip);
    }
    // Every measure this device's pictures take, taken at least once.
    const want = ["rows", "rules", "rhythm", "heads", "head", "findHit", "tkwo", "holder", "created", "kids"];
    check(`${d.name} every measure taken`, want.every((k) => (seen[k] ?? 0) > 0), seen);
  } finally {
    await app.close();
  }
}

for (const d of DEVICES) {
  try {
    await device(d);
  } catch (e) {
    failures.push(`${d.name}: ${String(e.stack ?? e).slice(0, 1200)}`);
  }
}
writeFileSync(join(out, "facts.json"), J({ failures, facts }, null, 2));
console.log(`${facts.length} pictures in ${out}`);
if (failures.length) {
  console.error(`${failures.length} checks failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("every check passed");
