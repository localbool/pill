// Pictures and measurements for UI/UX Audit Wave D (waves/active #33222), for the Step 3 visual audit (UI Quality Gate
// L2): a real hub and stand-in node, the lean seed plus an outcome with a task held by the member, Views (one project's
// list, one project with none, a thread's suggested View) and a CSV kept by the hub.
//   Desktop 1440x900 (mouse); tablet 834x1194 and 1194x834 (finger, coarse); phone 390x844 (finger, coarse).
//   Ink (dark) and Paper (light), PNG.
// Checked on each: the task's state word for what waits on the member ("Waiting on you", never "Needs you"); under a
// finger, every icon button in an outcome's and a task's head a 44px target that takes its own taps; on a phone, Find's
// Clear a 44px circle inside the 44px bar; the project's New discussion 44px tall and priority's (i) 44px; a View's facts
// with no mid-dot; the empty Views hint naming Wiki docs; the CSV cell bar's empty dash at 4.5:1 at least, its address
// and the view-only badge as tokens (no mid-dot); and, on a probe drawn into the page with the app's own classes, the
// version tabs of a page under review (.pgr-vs) 44px tall, a chip in words (.ech) and a composer chip's remove
// (.rte .ich .icx) 44px to the touch while their line keeps its height.
// The checks go to `facts.json`; any that fails is listed there and in the exit status (1), the pictures taken all the
// same.
// CHROME=… node test/ux-audit-wave-d-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp, synced } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";
import { seedViews } from "./views-seed.mjs";
import { ORDERS } from "./deliverables-inline-edit-fixtures.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/ux-audit-wave-d");
mkdirSync(out, { recursive: true });
const facts = [];
const failures = [];
const notes = [];
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const only = (process.env.WAVE_D_DEVICES ?? "desktop,tablet,tablet-wide,phone").split(",");

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "tablet-wide", width: 1194, height: 834, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => only.includes(d.name));

const TITLE = "Wave D touch audit";
const YOURS = "Confirm the release window";
const CLAIMED = "Wire the coarse targets";
const ASKING = "Release window check";

function check(name, cond, detail) {
  facts.push({ check: name, ok: !!cond, detail });
  if (!cond) failures.push(`${name}: ${typeof detail === "string" ? detail : J(detail).slice(0, 600)}`);
}

function seed(hub) {
  const must = (name, args) => {
    const r = cmd(hub, name, args);
    if (r.ok === false || r.error) throw new Error(`${name}: ${J(r).slice(0, 300)}`);
    return r;
  };
  const base = rows(hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent) ?? rows(hub, "outcome")[0];
  const project = base.project;
  must("outcome.create", { project, title: TITLE });
  const outcome = rows(hub, "outcome").find((o) => o.title === TITLE).id;
  const member = rows(hub, "member")[0]?.id ?? null;
  const file = (title, extra = {}) => must("item.file", { project, outcome, title, closes_on: { kind: "manual" }, ...extra }).result.output.item;
  let yours = null;
  try {
    yours = file(YOURS, member ? { holder: { kind: "member", member } } : {});
  } catch (e) {
    notes.push(`seed: a task held by the member: ${String(e.message).slice(0, 200)}`);
  }
  const claimed = file(CLAIMED);
  const worker = must("thread.create", { project, title: "Touch audit build", harness: "claude-code" });
  const workerId = worker?.result?.output?.row?.id ?? worker?.output?.row?.id ?? null;
  if (workerId) must("item.claim", { item: claimed, thread: workerId, lease: 3_600_000 });
  file("Measure the iPad heads");
  const views = seedViews(hub);
  for (const s of views.said) notes.push(`views seed: ${s}`);
  const showcase = `Wave D files ${Date.now().toString(36)}`;
  must("thread.create", { project, title: showcase, harness: "claude-code" });
  const thread = rows(hub, "thread").find((t) => t.title === showcase)?.id;
  const csv = registerKept(hub, { project, thread, name: "Regional orders.csv", mime: "text/csv", bytes: Buffer.from(ORDERS, "utf8") });
  // A long column name, for the cell bar on a phone: the name gives way, the reference (B2) stays whole.
  const longCsv = registerKept(hub, { project, thread, name: "Contacts.csv", mime: "text/csv", bytes: Buffer.from("Order,Customer email address for invoices\r\nSO-1,ana@example.com\r\nSO-2,li@example.com\r\n", "utf8") });
  // A Hive discussion an agent opened (origin: a thread), holding an open ask: its Agents row says "Waiting on you".
  let asking = null;
  try {
    const hive = rows(hub, "role").find((r) => r.project_role === "hive" && r.scope?.project === project)?.id ?? rows(hub, "role").find((r) => r.name === "hive")?.id;
    const by = thread ?? workerId;
    const t = cmd(hub, "thread.create", { project, title: `${ASKING} (agent)`, role: hive }, by);
    asking = t?.result?.output?.row?.id ?? t?.output?.row?.id ?? rows(hub, "thread").find((x) => x.title === `${ASKING} (agent)`)?.id ?? null;
    if (asking)
      cmd(hub, "ask.raise", {
        title: "Approve the release window",
        gate: "outside",
        context: "The release goes out Thursday at 10:00 for about an hour. Approve to post it on the status page; decline and it ships unannounced.",
        parts: [{ kind: "approve", action: "Post the release window", does: "Says the release is Thursday at 10:00, for about an hour", where: "The public status page", undo: "Take the note down" }],
      }, asking);
  } catch (e) {
    notes.push(`seed: a Hive discussion with an open ask: ${String(e.message).slice(0, 300)}`);
  }
  return { project, outcome, yours, claimed, worker: workerId, member, views, csv, longCsv, asking };
}

async function at(app, d, mode) {
  await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", {
    features: d.finger
      ? [
          { name: "hover", value: "none" },
          { name: "pointer", value: "coarse" },
          { name: "any-hover", value: "none" },
          { name: "any-pointer", value: "coarse" },
        ]
      : [],
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app')`, 30_000);
}

const go = (app, project, screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);

/** Shared page helpers: a visible box, a hit test at a point, a colour read as sRGB bytes, a contrast ratio. */
const LIB = `(() => {
  if (window.__wd) return true;
  const vis = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0;
  const box = (e) => { const r = e.getBoundingClientRect(); return { t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; };
  const hits = (e, x, y) => { if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null; const at = document.elementFromPoint(x, y); return !!at && (at === e || e.contains(at)); };
  /** Whether the element takes taps across a 44px square on its centre (its own box or its ::after reaching past it). */
  const target = (e) => {
    const r = e.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pts = [[cx, cy], [cx, cy - 21], [cx, cy + 21], [cx - 21, cy], [cx + 21, cy]];
    const res = pts.map(([x, y]) => hits(e, x, y));
    const what = (x, y) => { const at = document.elementFromPoint(x, y); return at ? at.tagName.toLowerCase() + (at.className && typeof at.className === 'string' ? '.' + at.className.trim().split(' ').filter(Boolean).join('.') : '') : null; };
    const missed = pts.flatMap(([x, y], i) => (res[i] === false ? [what(x, y)] : []));
    return { box: box(e), hit: res, missed, all: res.every((v) => v !== false) && res.filter((v) => v !== null).length >= 3 };
  };
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx2 = cv.getContext('2d', { willReadFrequently: true });
  const rgb = (c) => { cx2.clearRect(0, 0, 1, 1); cx2.fillStyle = '#000'; cx2.fillStyle = c; cx2.fillRect(0, 0, 1, 1); const d = cx2.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  /** The colour an element's text is drawn in over the first opaque background under it. */
  const bgOf = (e) => { const layers = []; for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } } let base = [255, 255, 255]; for (const c of layers.reverse()) base = base.map((v, i) => Math.round(c[i] * c[3] + v * (1 - c[3]))); return base; };
  const contrast = (e) => { const bg = bgOf(e); const f = rgb(getComputedStyle(e).color); const fg = bg.map((v, i) => Math.round(f[i] * f[3] + v * (1 - f[3]))); const a = lum(fg), b = lum(bg); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100; };
  window.__wd = { vis, box, hits, target, contrast };
  return true;
})()`;

async function picture(app, file) {
  await wait(350);
  await app.shot(join(out, `${file}.png`));
}

/** Every icon button in the outcome's and the task's heads: their boxes and taps. */
const HEADS = `(() => {
  // Each button the head holds, its own or a menu's trigger in its wrapper (.mw): two selectors, never \`>:is(.mw>.ib)\`,
  // which would ask one parent to be both the head and the wrapper.
  const heads = '.main.s10e :is(.mh.omh, .pgh.wrh, .tkbar, .tkd > .ih)';
  const sel = heads + ' > .ib, ' + heads + ' > .mw > .ib';
  return [...document.querySelectorAll(sel)].filter(__wd.vis).map((e) => ({ label: e.getAttribute('aria-label') || e.className, ...__wd.target(e) }));
})()`;

/** A probe drawn into the page with the app's own classes: version tabs, a chip in words, a composer chip's remove. */
const PROBE = `(() => {
  document.getElementById('wd-probe')?.remove();
  const host = document.querySelector('.main') ?? document.body;
  const p = document.createElement('div');
  p.id = 'wd-probe';
  p.style.cssText = 'position:fixed;left:24px;top:200px;z-index:2147483647;width:320px;padding:24px;background:var(--u-ground,var(--ground))';
  p.innerHTML = '<div class="pgr-vs"><button type="button" class="on">v3</button><button type="button">v2</button></div>' +
    '<p class="wd-line" style="margin:24px 0 0;font:var(--t-read,15px/22px sans-serif)">Read by <button type="button" class="ech"><span class="echt">Hive</span></button> then shipped.</p>' +
    '<p class="wd-bare" style="margin:0;font:var(--t-read,15px/22px sans-serif)">Read by Hive then shipped.</p>' +
    '<div class="rte" style="margin-top:24px"><div contenteditable="true" style="font:13px/22px sans-serif">Attach <span class="ich" contenteditable="false"><span class="icht">notes.md</span><span class="icx" role="button" aria-label="Remove">×</span></span> here and more words</div></div>' +
    '<p class="wd-file" style="margin:24px 0 0;font:var(--t-read,15px/22px sans-serif)">Kept as <span class="ech file"><span class="echt">notes.md</span></span> here.</p>';
  host.appendChild(p);
  const tab = p.querySelector('.pgr-vs button');
  const ech = p.querySelector('.ech');
  const icx = p.querySelector('.icx');
  const out = {
    pgrVs: __wd.box(tab),
    ech: __wd.target(ech),
    echLine: Math.round(p.querySelector('.wd-line').getBoundingClientRect().height * 10) / 10,
    bareLine: Math.round(p.querySelector('.wd-bare').getBoundingClientRect().height * 10) / 10,
    icx: __wd.target(icx),
    after: getComputedStyle(ech, '::after').content,
    fileAfter: getComputedStyle(p.querySelector('.wd-file .ech'), '::after').content,
  };
  // Beside the chips: a point just past each one's end, and (for the ×) one on the chip's name just before it.
  const at = (x, y) => document.elementFromPoint(x, y);
  const ib = icx.getBoundingClientRect(), chip = icx.closest('.ich').getBoundingClientRect(), eb = ech.getBoundingClientRect();
  const cy = ib.top + ib.height / 2;
  out.icxUpDown = [cy - 21, cy + 21].map((y) => { const a = at(ib.left + ib.width / 2, y); return !!a && (a === icx || icx.contains(a)); });
  out.pastChip = (() => { const a = at(chip.right + 3, cy); return a ? { icx: a === icx || icx.contains(a), editable: !!a.closest('[contenteditable=true]'), tag: a.tagName.toLowerCase() + '.' + (a.className || '') } : null; })();
  out.onName = (() => { const a = at(ib.left - 3, cy); return a ? { icx: a === icx || icx.contains(a), tag: a.tagName.toLowerCase() + '.' + (a.className || '') } : null; })();
  out.pastEch = (() => { const a = at(eb.right + 3, eb.top + eb.height / 2); return a ? { ech: a === ech || ech.contains(a), tag: a.tagName.toLowerCase() } : null; })();
  p.remove();
  return out;
})()`;

/** One step of a device's run: its failure is listed, and the next step still runs. */
async function stepOf(tag, what, fn) {
  try {
    await fn();
  } catch (e) {
    failures.push(`${tag} ${what}: ${String(e?.message ?? e).slice(0, 400)}`);
  }
}

async function device(d) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    const s = seed(app.hub);
    if (s.worker) await synced(app, s.worker).catch(() => {});
    for (const mode of ["ink", "paper"]) {
      const tag = `${d.name}-${d.width}x${d.height}-${mode === "ink" ? "dark" : "light"}`;
      await at(app, d, mode);
      await app.run(LIB);

      // 1. The outcome: its head's icon buttons; on a phone, Find opened with words in it and its Clear.
      await stepOf(tag, '1. The outcome', async () => {
      await go(app, s.project, { kind: "outcome", id: s.outcome });
      await app.until(`[...document.querySelectorAll('.main h1')].some((h) => h.textContent.includes(${J(TITLE)}))`, 20_000);
      await app.run(LIB);
      await wait();
      const heads = await app.run(HEADS);
      if (d.finger) check(`${tag} outcome head: icon buttons 44px and take their taps`, heads.length >= 2 && heads.every((h) => h.box.w >= 44 && h.box.h >= 44 && h.all), heads);
      else check(`${tag} outcome head: desktop keeps its 32px buttons`, heads.length >= 1 && heads.every((h) => h.box.h <= 36), heads);
      await picture(app, `${tag}-outcome`);
      if (d.name === "phone") {
        await app.run(`document.querySelector('.main .pgh .oc-fb')?.click()`);
        await app.until(`!!document.querySelector('.main .oc-srch-drawer input')`, 5_000);
        await app.run(`(() => { const i = document.querySelector('.main .oc-srch-drawer input'); i.value = 'touch'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await app.until(`!!document.querySelector('.main .oc-srch-drawer .oc-clr')`, 5_000);
        await wait();
        const clr = await app.run(`(() => { const c = document.querySelector('.main .oc-srch-drawer .oc-clr'), bar = c.closest('.srch'); const b = bar.getBoundingClientRect(), r = c.getBoundingClientRect(); const r0 = c.getBoundingClientRect(), cs = getComputedStyle(c); const name = (e) => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(' ').filter(Boolean).join('.') : ''); const why = { stack: document.elementsFromPoint(r0.left + r0.width / 2, r0.top + r0.height / 2).slice(0, 6).map(name), pe: cs.pointerEvents, vis: cs.visibility, z: cs.zIndex, pos: cs.position, labelPe: getComputedStyle(bar).pointerEvents, inputBox: __wd.box(bar.querySelector('input')) }; return { why, clear: __wd.target(c), bar: __wd.box(bar), radius: getComputedStyle(c).borderRadius, endGap: Math.round((b.right - r.right) * 10) / 10, inside: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 }; })()`);
        check(`${tag} Find's Clear 44x44 inside the 44px bar`, clr.clear.box.w >= 44 && clr.clear.box.h >= 44 && clr.clear.all && clr.bar.h === 44 && clr.inside && Math.abs(clr.endGap) <= 0.5, clr);
        await picture(app, `${tag}-outcome-find`);
      }
      });

      // 2. The member's own task: "Waiting on you", and the task's head under a finger.
      await stepOf(tag, "2. The member's own task", async () => {
      if (s.yours) {
        await go(app, s.project, { kind: "outcome", id: s.outcome, item: s.yours });
        await app.until(`!!document.querySelector('.main .itm .stl .st')`, 20_000);
        await wait();
        const word = await app.run(`document.querySelector('.main .itm .stl .st')?.textContent`);
        const page = await app.run(`document.querySelector('.main')?.innerText ?? ''`);
        check(`${tag} task state word`, word === "Waiting on you" && !/Needs you/.test(page), { word });
        const taskHeads = await app.run(HEADS);
        if (d.finger) {
          check(`${tag} task head: icon buttons 44px and take their taps`, taskHeads.length >= 1 && taskHeads.every((h) => h.box.w >= 44 && h.box.h >= 44 && h.all), taskHeads);
          check(`${tag} task head: Task menu measured, 44x44`, taskHeads.some((h) => h.label === "Task menu" && h.box.w >= 44 && h.box.h >= 44 && h.all), taskHeads.map((h) => [h.label, h.box.w, h.box.h]));
        }
        const closes = await app.run(`[...document.querySelectorAll('.main .itm .tkfd')].find((f) => f.firstElementChild.textContent === 'Closes')?.lastElementChild.textContent ?? null`);
        check(`${tag} Closes in words, no mid-dot`, closes === "Manual, You", closes);
        await picture(app, `${tag}-task-yours`);
      } else notes.push(`${tag}: no task held by the member to picture`);
      });

      // 3. The project: New discussion and priority's (i).
      // (A phone opens a project at its sidebar list; its (i) is app.css's 44 there, and New discussion is not drawn.)
      if (d.name !== "phone") await stepOf(tag, '3. The project', async () => {
      await go(app, s.project, { kind: "none" });
      await app.until(`!!document.querySelector('.main #pj-t')`, 20_000);
      await wait();
      const proj = await app.run(`(() => { const nd = document.querySelector('.main > .mh > .btn.pj-nd'), pi = document.querySelector('.main .gl-h .pri-i'); return { nd: __wd.vis(nd) ? __wd.target(nd) : null, pri: __wd.vis(pi) ? __wd.target(pi) : null }; })()`);
      if (d.finger && d.name !== "phone") check(`${tag} project: New discussion 44px tall`, proj.nd && proj.nd.box.h >= 44 && proj.nd.all, proj.nd);
      if (d.finger) check(`${tag} project: priority (i) 44px`, proj.pri && proj.pri.box.w >= 44 && proj.pri.box.h >= 44, proj.pri);
      await picture(app, `${tag}-project`);
      });

      // 4. Agents: the state words.
      await stepOf(tag, '4. Agents', async () => {
      await go(app, s.project, { kind: "agent-discussions" });
      await wait(1200);
      if (s.asking) await app.until(`/Waiting on you/.test(document.querySelector('.main')?.innerText ?? '')`, 20_000).catch(() => {});
      await wait();
      const agents = await app.run(`document.querySelector('.main')?.innerText ?? ''`);
      // The table's State column where the table is drawn (.ags-c3), else the list's state word at a row's end (.ags-w).
      const states = await app.run(`[...document.querySelectorAll('.main .ags-c3, .main .ags-w')].filter(__wd.vis).map((c) => ({ table: c.classList.contains('ags-c3'), text: c.textContent, sw: c.scrollWidth, cw: c.clientWidth }))`);
      const waiting = states.filter((c) => c.text === "Waiting on you");
      check(`${tag} agents: "Waiting on you" whole (${waiting[0]?.table ? "table State column" : "list row"})`, waiting.length >= 1 && waiting.every((c) => c.sw <= c.cw), { waiting, states: states.slice(0, 6) });
      check(`${tag} agents: no state word cut`, states.every((c) => c.sw <= c.cw), states.filter((c) => c.sw > c.cw));
      check(`${tag} agents: never "Needs you"`, !/Needs you/.test(agents), agents.slice(0, 300));
      facts.push({ file: `${tag}-agents`, waitingOnYou: /Waiting on you/.test(agents), states });
      await picture(app, `${tag}-agents`);
      });

      // 5. Views: a project's list (facts with no mid-dot), then a project with none (the hint).
      await stepOf(tag, '5. Views', async () => {
      if (s.views.project) {
        await go(app, s.views.project, { kind: "views" });
        await app.until(`!!document.querySelector('.main .vw-ls')`, 20_000).catch(() => {});
        await wait();
        const vw = await app.run(`(() => { const ls = [...document.querySelectorAll('.main .vw-ls')].filter(__wd.vis); return { n: ls.length, text: ls.map((e) => e.textContent).slice(0, 4), dots: ls.filter((e) => /·/.test(e.textContent) || [...e.children].some((c) => getComputedStyle(c, '::before').content.includes('·'))).length, gap: ls[0] ? getComputedStyle(ls[0]).columnGap : null }; })()`);
        check(`${tag} views: facts with no mid-dot`, vw.n > 0 && vw.dots === 0 && vw.gap === "12px", vw);
        await picture(app, `${tag}-views`);
      }
      if (s.views.empty) {
        await go(app, s.views.empty, { kind: "views" });
        await app.until(`/No views yet/.test(document.querySelector('.main')?.innerText ?? '')`, 20_000).catch(() => {});
        await wait();
        const hint = await app.run(`document.querySelector('.main')?.innerText ?? ''`);
        check(`${tag} views: empty hint names Wiki docs`, /pin a Deliverable or a Wiki doc from its More menu/.test(hint), hint.slice(0, 300));
        await picture(app, `${tag}-views-empty`);
      }
      });

      // 6. The CSV: the empty cell bar's dash, its contrast; then a cell chosen, its address as tokens.
      await stepOf(tag, '6. The CSV', async () => {
      if (s.longCsv && d.name === "phone") {
        await go(app, s.project, { kind: "deliverable", id: s.longCsv });
        await app.until(`!!document.querySelector('.main .dla-cellbar-at') && document.querySelectorAll('.main [role=gridcell]').length > 1`, 30_000);
        await wait(400);
        await app.run(`(() => { const c = document.querySelectorAll('.main [role=gridcell]')[1]; c?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); c?.click(); return !!c; })()`);
        await wait(400);
        const ref = await app.run(`(() => { const a = document.querySelector('.main .dla-cellbar-at'), b = a?.querySelector(':scope > b'), n = a?.querySelector(':scope > span'); return b ? { ref: b.textContent, sw: b.scrollWidth, cw: b.clientWidth, name: n?.textContent ?? null, nameCut: n ? n.scrollWidth > n.clientWidth : null } : null; })()`);
        check(`${tag} CSV cell bar: a long column name never cuts the reference`, !!ref && ref.ref === "B2" && ref.sw <= ref.cw, ref);
        await picture(app, `${tag}-csv-long-header`);
      }
      if (s.csv) {
        await go(app, s.project, { kind: "deliverable", id: s.csv });
        await app.until(`!!document.querySelector('.main .dla-cellbar-at')`, 30_000);
        await wait(600);
        const dash = await app.run(`(() => { const a = document.querySelector('.main .dla-cellbar-at'); return { text: a.textContent, empty: a.hasAttribute('data-empty'), ratio: __wd.contrast(a) }; })()`);
        check(`${tag} CSV cell bar: empty dash at 4.5:1 at least`, dash.empty && dash.text === "—" && dash.ratio >= 4.5, dash);
        await picture(app, `${tag}-csv`);
        await app.run(`(() => { const c = document.querySelectorAll('.main [role=gridcell]')[1] ?? document.querySelector('.main [role=gridcell]'); c?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); c?.click(); return !!c; })()`);
        await wait(400);
        const addr = await app.run(`(() => { const a = document.querySelector('.main .dla-cellbar-at'); const b = document.querySelector('.main .dla-badge'); return { text: a.textContent.replace(/\\s+/g, ' ').trim(), tokens: a.children.length, badge: b?.textContent ?? null }; })()`);
        check(`${tag} CSV cell bar: address as tokens, no mid-dot`, !/·/.test(addr.text) && (addr.text === "—" || addr.tokens >= 1) && !/·/.test(addr.badge ?? ""), addr);
        await picture(app, `${tag}-csv-cell`);
      }
      });

      // 7. The probe: version tabs, a chip in words, a composer chip's remove (under a finger: 44px; with a mouse: as was).
      await stepOf(tag, '7. The probe', async () => {
      await app.run(LIB);
      const probe = await app.run(PROBE);
      if (d.finger) {
        check(`${tag} probe: version tab 44px tall`, probe.pgrVs.h >= 44, probe.pgrVs);
        check(`${tag} probe: chip in words 44px tall to the touch, never past its ends, its line kept`, probe.ech.hit[0] && probe.ech.hit[1] && probe.ech.hit[2] && probe.pastEch && !probe.pastEch.ech && Math.abs(probe.echLine - probe.bareLine) <= 2, probe);
        check(`${tag} probe: a plain file chip draws no hit area`, probe.fileAfter === "none" || probe.fileAfter === "normal", probe.fileAfter);
        check(`${tag} probe: composer chip's remove 44px tall, never sideways`, probe.icxUpDown.every(Boolean) && probe.pastChip && !probe.pastChip.icx && probe.pastChip.editable && probe.onName && !probe.onName.icx, { upDown: probe.icxUpDown, past: probe.pastChip, name: probe.onName, box: probe.icx.box });
      } else check(`${tag} probe: no hit expander with a mouse`, probe.after === "none" || probe.after === "normal", probe);
      });

    }
  } catch (e) {
    failures.push(`${d.name}: ${String(e?.stack ?? e).slice(0, 800)}`);
  } finally {
    await app.close();
  }
}

for (const d of DEVICES) await device(d);
writeFileSync(join(out, "facts.json"), J({ failures, notes, facts }, null, 2));
console.log(`ux-audit-wave-d: ${facts.filter((f) => f.check).length} checks, ${failures.length} failed; pictures in ${out}`);
for (const f of failures) console.log(`FAIL ${f}`);
for (const n of notes) console.log(`note ${n}`);
process.exit(failures.length ? 1 : 0);
