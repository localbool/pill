// Layer 2 pictures and geometry for UI/UX Audit Wave F1 (waves/active #33839; the 4-layer UI gate,
// `engineering/ui-quality-gate`), against a real hub (demo/run.mjs), in Ink and Paper, on a desktop (1440 by 900 and
// 1024 by 768, a mouse), an iPad upright (834 by 1194, a finger) and a phone (390 by 844, a finger):
//
//   1. board:    the stream; under a finger every author, replies and #channel link 44x44, no two overlapping (UX-03);
//   2. pane:     Home and a long thread: the pane's scroller runs to the pane's right edge (UX-16), and the rail's
//                open button carries its bar (UX-17);
//   3. mentions: @ in a project thread with a background wait: each role's Pill Pal drawn (not its capsule), and the
//                background line's chevron never drawn through the list (UX-29);
//   4. picker:   the composer's model picker on each harness's view: the box as tall as its rows, no void (UX-37(1));
//   5. harness:  Settings > Models > a harness's Installation with a machine that says its version as "1" (UX-26);
//   6. wiki:     a page two sub-wikis down ("Ops"): each trail part's press area 44x44, none crossing another (UX-45);
//   7. onboard:  onboarding opened with `?mode=paper` over a kept Dark: its Theme reads Light.
//
// Each check is printed as `ok` or `FAIL` with its numbers; `audit.json` holds them all. It exits 1 when one fails.
//
//   CHROME=… node test/ux-audit-wave-f1-shots.mjs <folder> [desktop|desktop-1024|ipad-port|phone ...]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "ux-f1-shots");
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const audit = [];
let failed = 0;
const check = (name, ok, facts) => {
  audit.push({ name, ok, facts });
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${J(facts)}`);
};
const note = (name, facts) => {
  audit.push({ name, note: true, facts });
  console.log(`note ${name} ${J(facts)}`);
};

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false, scale: 1, does: ["board", "pane", "sheets", "mentions", "picker", "harness", "onboard"] },
  { name: "ipad-land", width: 1194, height: 834, finger: true, scale: 1, does: ["sheets"] },
  { name: "desktop-1024", width: 1024, height: 768, finger: false, scale: 1, does: ["pane"] },
  { name: "ipad-port", width: 834, height: 1194, finger: true, scale: 1, does: ["board", "pane", "wiki"] },
  { name: "phone", width: 390, height: 844, finger: true, scale: 2, does: ["board", "pane", "mentions", "picker", "harness", "wiki"] },
].filter((d) => !only.length || only.includes(d.name));
const MODES = ["ink", "paper"];
const ASK = "Show me a background wait";

// ---------------------------------------------------------------- what each frame reads

const BOARD = `(() => {
  const r1 = (v) => Math.round(v * 10) / 10;
  const log = document.querySelector('.s10m .ab-stream .ab-logw');
  if (!log) return null;
  const lr = log.getBoundingClientRect();
  const es = [...log.querySelectorAll('.ab-log :is(a[href], button)')].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible')
    .map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.top >= lr.top - 0.5 && r.bottom <= lr.bottom + 0.5);
  const kind = (e) => e.tagName.toLowerCase() + '.' + [...e.classList].join('.');
  const kinds = {};
  for (const { e } of es) kinds[kind(e)] = (kinds[kind(e)] ?? 0) + 1;
  const small = es.filter(({ r }) => r.width < 43.5 || r.height < 43.5).map(({ e, r }) => [kind(e), r1(r.width), r1(r.height)]);
  const overlaps = [];
  for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
    const a = es[i], b = es[j];
    if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 0.5 && h > 0.5) overlaps.push([kind(a.e), kind(b.e)]);
  }
  const rows = [...log.querySelectorAll('.ab-log .ab-row')].slice(0, 8);
  return {
    board: Math.round(document.querySelector('.s10m').getBoundingClientRect().width),
    coarse: matchMedia('(pointer: coarse)').matches,
    display: [...new Set(rows.map((r) => getComputedStyle(r).display))],
    targets: es.length, kinds, small: small.slice(0, 6), overlaps: overlaps.slice(0, 6),
    chl: { links: log.querySelectorAll('.ab-log a.ab-chl').length, words: log.querySelectorAll('.ab-log span.ab-chl').length },
    overflowX: document.documentElement.scrollWidth - innerWidth,
  };
})()`;

/** The pane's scrollers: each one that scrolls, its right edge against the pane's. And the rail's open button. */
const PANE = `(() => {
  const r0 = (v) => Math.round(v);
  const app = document.querySelector('.app.r27');
  const panes = [...app.children].filter((e) => e.matches('.main, .th, section') && e.getClientRects().length);
  const scrollers = [];
  for (const pane of panes) {
    const pr = pane.getBoundingClientRect();
    for (const e of [pane, ...pane.querySelectorAll('*')]) {
      const cs = getComputedStyle(e);
      if (!/(auto|scroll)/.test(cs.overflowY) || e.scrollHeight <= e.clientHeight + 1) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 200 || r.height < 200) continue;
      scrollers.push({ cls: e.tagName.toLowerCase() + '.' + [...e.classList].join('.'), left: r0(r.left), right: r0(r.right), width: r0(r.width), pane: { cls: [...pane.classList].join('.'), left: r0(pr.left), right: r0(pr.right) }, gapRight: r0(pr.right - r.right), bar: e.offsetWidth - e.clientWidth });
    }
  }
  const b = document.querySelector('.rail button[aria-current]');
  let rail = null;
  if (b && b.getClientRects().length) {
    const cs = getComputedStyle(b, '::before'), br = b.getBoundingClientRect(), rr = b.closest('.rail').getBoundingClientRect();
    const bar = { w: parseFloat(cs.width), h: parseFloat(cs.height), left: br.left + parseFloat(cs.left), top: cs.top === 'auto' ? null : br.top + parseFloat(cs.top), bottom: cs.bottom === 'auto' ? null : br.bottom - parseFloat(cs.bottom) };
    rail = { current: b.getAttribute('aria-label'), content: cs.content, bar, barInRail: bar.left >= rr.left - 0.5 && bar.left + bar.w <= rr.right + 0.5, bg: cs.backgroundColor, tile: getComputedStyle(b).backgroundColor, btn: [r0(br.left), r0(br.top), r0(br.width), r0(br.height)], rail: [r0(rr.left), r0(rr.width), r0(rr.height)] };
  }
  // The column: the head's, the turns' and the foot's start and end edges (the same before and after the scroller
  // spans the pane: only the scrollbar moves).
  const th = document.querySelector('.app.r27>.th');
  let column = null;
  if (th) {
    const edge = (e, inner) => { if (!e) return null; const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return inner ? [r0(r.left + parseFloat(cs.paddingLeft)), r0(r.right - parseFloat(cs.paddingRight) - (e.offsetWidth - e.clientWidth))] : [r0(r.left), r0(r.right)]; };
    column = { head: edge(th.querySelector(':scope>.thh')), turns: edge(th.querySelector(':scope>.msgs, :scope>.home-msgs'), true), foot: edge(th.querySelector(':scope>.th-foot, :scope>.cmp')), pane: edge(th) };
  }
  return { scrollers, rail, column, phone: app.classList.contains('phn') };
})()`;

const MENTIONS = `(() => {
  const p = document.querySelector('.mnp');
  if (!p) return null;
  const pr = p.getBoundingClientRect();
  const avs = [...p.querySelectorAll('.ab-av')].map((a) => ({ pal: a.dataset.pal, cut: a.dataset.cut, h: Math.round(a.getBoundingClientRect().height) }));
  const chain = (e) => { const out = []; for (let x = e; x && x !== document.documentElement; x = x.parentElement) { const cs = getComputedStyle(x); if (cs.zIndex !== 'auto' || cs.transform !== 'none' || cs.position === 'fixed' || cs.isolation === 'isolate' || cs.contain !== 'none' || x.matches(':popover-open')) out.push([x.tagName.toLowerCase() + '.' + [...x.classList].join('.'), cs.position, cs.zIndex, cs.transform !== 'none' ? 't' : '', x.matches(':popover-open') ? 'top-layer' : '']); } return out; };
  const chev = document.querySelector('.tray .tray-h .chv') ?? document.querySelector('.tray .tray-h');
  let bleed = null;
  if (chev) {
    const cr = chev.getBoundingClientRect();
    const pts = [[cr.left + cr.width / 2, cr.top + cr.height / 2], [cr.left + 1, cr.top + 1], [cr.right - 1, cr.bottom - 1]];
    const under = pts.filter(([x, y]) => x >= pr.left && x <= pr.right && y >= pr.top && y <= pr.bottom);
    bleed = { chev: [Math.round(cr.left), Math.round(cr.top), Math.round(cr.width), Math.round(cr.height)], underList: under.length, through: under.filter(([x, y]) => !p.contains(document.elementFromPoint(x, y))).length, chevChain: chain(chev) };
  }
  return { list: [Math.round(pr.left), Math.round(pr.top), Math.round(pr.width), Math.round(pr.height)], bg: getComputedStyle(p).backgroundColor, opacity: getComputedStyle(p).opacity, z: getComputedStyle(p).zIndex, avs, listChain: chain(p), bleed, trace: (globalThis.__pillPalTrace ?? []).slice(-12), webgl: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })(), dpr: devicePixelRatio };
})()`;

const PICKER = `(() => {
  const box = document.querySelector('.u-mp');
  if (!box) return null;
  const br = box.getBoundingClientRect();
  const list = box.querySelector('.u-mp-list'), rows = box.querySelector('.u-mp-rows');
  const shown = [...box.querySelectorAll('.u-mp-rows .u-mp-row')].filter((r) => r.getClientRects().length);
  const last = shown.at(-1)?.getBoundingClientRect();
  const lr = list.getBoundingClientRect();
  const dock = box.querySelector('.u-mp-dock');
  const chip = document.querySelector('.u-mp-chip[aria-expanded=true]') ?? document.querySelector('.th .comp .u-mp-chip');
  const cr = chip?.getBoundingClientRect();
  const view = box.querySelector('.u-mp-view[aria-checked=true]');
  return {
    view: view?.getAttribute('aria-label') ?? view?.dataset.view ?? null, rows: shown.length, varRows: box.style.getPropertyValue('--u-mp-rows'),
    box: Math.round(br.height), list: Math.round(lr.height), rowsH: Math.round(rows.scrollHeight),
    void: Math.round(lr.bottom - (last ? last.bottom : lr.top)), dock: dock && !dock.hidden ? Math.round(dock.getBoundingClientRect().height) : 0,
    scrolls: list.scrollHeight > list.clientHeight + 1,
    chipGap: cr ? Math.round(Math.min(Math.abs(br.top - cr.bottom), Math.abs(cr.top - br.bottom))) : null,
    sheet: box.classList.contains('u-mp-sheet'),
  };
})()`;

const WIKI = `(() => {
  const tls = [...document.querySelectorAll('.wk .wk-read > .u-cr .u-cr-a')].filter((e) => e.getClientRects().length);
  const hits = tls.map((e) => {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e, '::before');
    const on = cs.content !== 'none' && cs.position === 'absolute';
    const box = on ? { l: r.left + parseFloat(cs.left), t: r.top + parseFloat(cs.top), r: r.right - parseFloat(cs.right), b: r.bottom - parseFloat(cs.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom };
    const probe = [[box.l + 1, (box.t + box.b) / 2], [box.r - 1, (box.t + box.b) / 2], [(box.l + box.r) / 2, box.t + 1], [(box.l + box.r) / 2, box.b - 1]];
    const at = probe.map(([x, y]) => { const h = document.elementFromPoint(x, y); return !!h && (h === e || e.contains(h)) ? 'own' : h ? h.tagName.toLowerCase() + '.' + [...h.classList].join('.') : 'none'; });
    return { name: e.textContent.trim(), w: Math.round(box.r - box.l), h: Math.round(box.b - box.t), box, hit: at.every((a) => a === 'own'), at: at.every((a) => a === 'own') ? undefined : at };
  });
  const cross = [];
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
    const a = hits[i].box, b = hits[j].box;
    if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5) cross.push([hits[i].name, hits[j].name]);
  }
  return { parts: hits.map(({ name, w, h, hit, at }) => ({ name, w, h, hit, at })), cross, coarse: matchMedia('(pointer: coarse)').matches };
})()`;

/** As harness-manual-update-shots.mjs's: a machine for Codex that says its version as a bare "1". */
const STUB = `(() => {
  const p = __pill.the();
  const machines = { codex: [{ node: 'n-mac', name: 'Studio Mac', online: true, installed: true, version: '1' }, { node: 'n-box', name: 'Build Box', online: true, installed: true, version: 'codex-cli 0.167.1' }] };
  const says = { codex: [{ node: 'n-mac', state: 'current', installed_version: '1' }, { node: 'n-box', state: 'current', installed_version: 'codex-cli 0.167.1' }] };
  const read = p.read.bind(p);
  p.read = (name, args, ...rest) => name !== 'harness.versions' ? read(name, args, ...rest) : read(name, args, ...rest).then((r) => {
    const hs = [...(r.harnesses ?? [])];
    for (const h of Object.keys(machines)) if (!hs.some((x) => String(x.harness).toLowerCase() === h)) hs.push({ harness: h });
    return { ...r, harnesses: hs.map((x) => (machines[String(x.harness).toLowerCase()] ? { ...x, nodes: machines[String(x.harness).toLowerCase()] } : x)) };
  });
  p.harnessUpdates = async (harness, action, node) => ({ harness, nodes: (says[harness] ?? []).filter((n) => !node || n.node === node) });
  return true;
})()`;

const HARNESS = `(() => {
  const rows = [...document.querySelectorAll('.us-page .hx-ver li[data-node]')];
  return rows.map((li) => ({ node: li.dataset.node, lines: [...li.querySelectorAll('*')].filter((e) => !e.children.length && e.textContent.trim()).map((e) => e.textContent.trim()) }));
})()`;

const ONBOARD = `(() => {
  const seg = document.querySelector('.onb .onb-bar-r [data-slot=segmented-control], .onb .onb-bar-r .onb-seg');
  if (!seg) return null;
  const items = [...seg.querySelectorAll('[data-slot=segmented-control-item]')];
  const on = items.find((e) => e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-pressed') === 'true' || e.getAttribute('aria-selected') === 'true' || e.hasAttribute('data-selected') || e.dataset.state === 'on' || e.dataset.state === 'checked');
  return { shown: on?.textContent.trim() ?? null, mode: document.documentElement.dataset.mode, attrs: on ? [...on.attributes].map((a) => a.name + '=' + a.value).join(' ') : items.map((e) => [...e.attributes].map((a) => a.name).join(',')).join(' | ') };
})()`;

// ---------------------------------------------------------------- the run

/** Every step said as it starts, so a run that stalls says where. */
const step = (what) => console.log(`step ${what}`);

async function typed(app, text) {
  await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); return true; })()`);
  await app.send("Input.insertText", { text });
}

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, webgl: true, long: 1, entries: 40, scale: d.scale });
  const base = `http://127.0.0.1:${app.port}/`;
  const project = app.world.projects[0];
  const shot = (name) => app.shot(join(out, `${name}.png`));
  /** A hub command's answer, or `{ timeout: true }` after 10 s: a send that never answers never holds the run. */
  const asked = (expr) => app.run(`Promise.race([(${expr}), new Promise((r) => setTimeout(() => r({ timeout: true }), 10000))])`);
  const to = async (mode) => {
    await app.send("Page.navigate", { url: `${base}?mode=${mode}#/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .app') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
    if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
  };
  const go = (screen, p = null) => app.run(`(__pill.go({ project: ${J(p)}, screen: ${J(screen)} }), true)`);
  const settle = async () => {
    await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    // Running animations at rest, for 3 s at most: a sheet's snap may be held by a scroll it waits on, and never end.
    await app.run(`Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 3000))]).then(() => true)`).catch(() => null);
    await wait(300);
  };
  try {
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // Threads made once per device: one in the project waiting on its background group (mentions), one outside any
    // project, with a model picker in its composer.
    let pThread = null;
    let oThread = null;
    for (const mode of MODES) {
      const tag = `${d.name}-${mode}`;
      await to(mode);

      if (d.does.includes("board")) {
        step(`board ${tag}`);
        await app.run(`localStorage.removeItem('pill.board.layout')`);
        await go({ kind: "board" }, project);
        await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 20_000);
        if (!d.finger) await app.run(`(() => { const e = [...document.querySelectorAll('.s10m .ab-li')].find((e) => e.querySelector('.ab-nm')?.textContent.trim() === 'All channels'); e?.click(); return true; })()`);
        // A row with replies in view (scrolled back to one: a finger's rows are taller, the virtual list holds fewer).
        await app.run(`(async () => { const w = document.querySelector('.s10m .ab-stream .ab-logw'); for (let i = 0; i < 80; i++) { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find((r) => r.querySelector('.ab-rep')); if (r) { r.scrollIntoView({ block: 'center' }); await new Promise((d) => setTimeout(d, 200)); return true; } if (!w || w.scrollTop <= 0) return false; w.scrollTop -= 300; await new Promise((d) => setTimeout(d, 120)); } return false; })()`).catch(() => null);
        await settle();
        const b = await app.run(BOARD);
        if (d.finger) check(`board ${tag}`, !!b && b.small.length === 0 && b.overlaps.length === 0 && b.chl.links === 0 && !!b.kinds["a.ab-who"] && !!b.kinds["button.ab-rep"], b);
        else check(`board ${tag}`, !!b && b.targets > 0 && b.overflowX <= 0, b);
        await shot(`board-${tag}`);
      }

      if (d.does.includes("pane")) {
        step(`pane ${tag}`);
        await go({ kind: "none" });
        await app.until(`!!document.querySelector('.rail button[aria-current]') || !!document.querySelector('.app.r27.phn')`, 15_000);
        await settle();
        const h = await app.run(PANE);
        const railOk = !!h.rail && h.rail.content !== "none" && h.rail.content !== "normal" && h.rail.barInRail && (h.phone ? h.rail.bar.w >= 12 && h.rail.bar.h >= 2 : h.rail.bar.w >= 2 && h.rail.bar.h >= 16);
        check(`rail home ${tag}`, railOk, h.rail);
        note(`home scrollers ${tag}`, { scrollers: h.scrollers, column: h.column });
        await shot(`home-${tag}`);
        const long = app.world.long[0];
        await go({ kind: "thread", id: long });
        await app.until(`!!document.querySelector('.th .msgs') && document.querySelector('.th .msgs').scrollHeight > document.querySelector('.th .msgs').clientHeight`, 20_000).catch(() => null);
        await settle();
        const t = await app.run(PANE);
        // The turns' box itself (whether or not its history has come in yet to scroll): its right edge the pane's.
        const main = await app.run(`(() => { const m = document.querySelector('.app.r27>.th>.msgs'), p = m?.parentElement; if (!m) return null; const r = m.getBoundingClientRect(), pr = p.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), pane: [Math.round(pr.left), Math.round(pr.right)], gapRight: Math.round(pr.right - r.right), scrolls: m.scrollHeight > m.clientHeight, bar: m.offsetWidth - m.clientWidth }; })()`);
        check(`thread scroller at the pane's edge ${tag}`, !!main && main.gapRight <= 1, { main, column: t.column });
        await shot(`thread-${tag}`);
      }

      if (d.does.includes("sheets")) {
        step(`sheets ${tag}`);
        // What the thread pane holds in place but draws over the window keeps its own box (Review 1 P1-1): a sheet
        // opened in a thread is centred on the window and its scrim spans it; the selection's menu stands where it
        // says (its computed left its inline left).
        const long = app.world.long[0];
        await go({ kind: "thread", id: long }, null);
        await app.until(`!!document.querySelector('.th header [aria-label=More]') && [...document.querySelectorAll('.msgs .ag p')].length > 0`, 20_000).catch(() => null);
        await app.run(`(document.querySelector('.th header [aria-label=More]')?.click(), true)`);
        await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === 'Move to')`, 5_000).catch(() => null);
        await app.run(`([...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === 'Move to')?.click(), true)`);
        await app.until(`!!document.querySelector('.u-sheet')`, 8_000).catch(() => null);
        await settle();
        const sheet = await app.run(`(() => {
          const s = document.querySelector('.u-sheet'), sc = document.querySelector('.u-scrim');
          if (!s) return null;
          const r = s.getBoundingClientRect(), q = sc?.getBoundingClientRect();
          return { inPane: !!s.closest('.th'), centre: Math.round((r.left + r.right) / 2 - innerWidth / 2), sheet: [Math.round(r.left), Math.round(r.right)], scrim: q ? [Math.round(q.left), Math.round(q.right)] : null, vw: innerWidth, margin: getComputedStyle(s).marginLeft };
        })()`);
        // Drawn in place in the pane (what Review 1 P1-1 is about), with its scrim, and that scrim the whole window.
        check(`thread sheet centred, its scrim the window ${tag}`, !!sheet && sheet.inPane === true && Math.abs(sheet.centre) <= 1 && !!sheet.scrim && sheet.scrim[0] <= 0 && sheet.scrim[1] >= sheet.vw, sheet);
        await shot(`sheet-${tag}`);
        await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await app.until(`!document.querySelector('.u-sheet')`, 5_000).catch(() => null);
        await app.run(`(() => { for (const p of document.querySelectorAll('.msgs .ag p')) { const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); for (let n; (n = walk.nextNode()); ) { const m = /[A-Za-z]{6,}/.exec(n.textContent); if (!m) continue; const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } } return false; })()`);
        await app.until(`!!document.querySelector('.slm')`, 5_000).catch(() => null);
        await settle();
        const slm = await app.run(`(() => { const e = document.querySelector('.slm'); if (!e) return null; return { inline: e.style.left, computed: getComputedStyle(e).left, margin: getComputedStyle(e).marginLeft, inPane: !!e.closest('.th') }; })()`);
        check(`selection menu where it says ${tag}`, !!slm && slm.inPane === true && slm.inline === slm.computed && parseFloat(slm.margin) === 0, slm);
        await app.run(`(getSelection().removeAllRanges(), true)`);
      }

      if (d.does.includes("mentions")) {
        step(`mentions ${tag}`);
        if (!pThread) {
          const made = await asked(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Release check", harness: "claude-code" }).answer`);
          pThread = made?.output?.row?.id ?? null;
          if (pThread) {
            // A project's new thread may come to this device only as its screen opens: sent once the hub has it.
            await app.until(`!!__pill.the().row('thread', ${J(pThread)})`, 10_000).catch(() => null);
            await asked(`__pill.the().send("thread.send", { thread: ${J(pThread)}, text: ${J(ASK)} }).answer`);
          }
        }
        if (!pThread) check(`mentions ${tag}`, false, { why: "no project thread" });
        else {
          await go({ kind: "thread", id: pThread }, project);
          await app.until(`!!document.querySelector('.comp #msg')`, 15_000);
          await app.until(`!!document.querySelector('.tray .tray-h')`, 30_000).catch(() => note(`mentions ${tag}`, "no background line came"));
          await typed(app, "@");
          await app.until(`!!document.querySelector('[data-slot=trigger-menu-content][data-open] .ab-av')`, 10_000).catch(() => null);
          await app.until(`[...document.querySelectorAll('.mnp .ab-av')].every((a) => a.dataset.pal === '3d')`, 15_000).catch(() => null);
          await settle();
          const m = await app.run(MENTIONS);
          const drawn = !!m && m.avs.length > 0 && m.avs.every((a) => a.pal === "3d");
          const clean = !!m && (!m.bleed || m.bleed.through === 0);
          check(`mentions pals drawn ${tag}`, drawn, m && { avs: m.avs, trace: m.trace, webgl: m.webgl, dpr: m.dpr });
          check(`mentions over the background line ${tag}`, clean, m && { list: m.list, bg: m.bg, opacity: m.opacity, z: m.z, bleed: m.bleed, listChain: m.listChain });
          await shot(`mentions-${tag}`);
          await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          await app.run(`(() => { const t = document.querySelector('#msg'); t.value = ''; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`).catch(() => null);
        }
      }

      if (d.does.includes("picker")) {
        step(`picker ${tag}`);
        if (!oThread) {
          const made = await asked(`__pill.the().send("thread.create", { project: null, title: "Pick a model", harness: "claude-code" }).answer`);
          oThread = made?.output?.row?.id ?? null;
          if (oThread) await app.until(`!!__pill.the().row('thread', ${J(oThread)})`, 10_000).catch(() => null);
        }
        await go({ kind: "thread", id: oThread });
        await app.until(`!!document.querySelector('.th .comp .u-mp-chip')`, 15_000);
        await app.run(`document.querySelector('.th .comp .u-mp-chip').click()`);
        await app.until(`!!document.querySelector('.u-mp .u-mp-rows')`, 10_000);
        await settle();
        const views = await app.run(`[...document.querySelectorAll('.u-mp .u-mp-view')].map((v) => v.dataset.view)`);
        const seen = [];
        for (const v of views) {
          await app.run(`document.querySelector('.u-mp .u-mp-view[data-view=' + CSS.escape(${J(v)}) + ']').click()`);
          await settle();
          const p = await app.run(PICKER);
          seen.push(p);
          // A view as tall as its rows: no more than a row's slack under its last row (an empty view's words take one).
          check(`picker ${tag} ${p?.view}`, !!p && (p.rows === 0 || p.void <= 8 || p.scrolls), p);
          if (p && (p.rows === 1 || p.rows >= 3)) await shot(`picker-${tag}-${p.rows}-rows`);
        }
        // A search on the smallest view (Review 1 P2-1): the box grows to show what it finds across every harness, up
        // to the longest view, and never shrinks as more words narrow it; cleared, it is the view's height again.
        const small = seen.filter((p) => p && p.rows > 0).sort((a, b) => a.rows - b.rows)[0];
        if (small) {
          const v = views[seen.indexOf(small)];
          await app.run(`document.querySelector('.u-mp .u-mp-view[data-view=' + CSS.escape(${J(v)}) + ']').click()`);
          await settle();
          const before = (await app.run(PICKER))?.box;
          await app.run(`(() => { const q = document.querySelector('.u-mp .u-mp-q'); q.focus(); return true; })()`);
          await app.send("Input.insertText", { text: "a" });
          await settle();
          const wide = await app.run(PICKER);
          await app.send("Input.insertText", { text: "z" });
          await settle();
          const narrow = await app.run(PICKER);
          await app.run(`(() => { const q = document.querySelector('.u-mp .u-mp-q'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(q, ''); q.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
          await settle();
          const cleared = (await app.run(PICKER))?.box;
          // More than one result where the view held one: the box grew for them.
          const fits = !!wide && (wide.rows <= small.rows || wide.box > before);
          check(`picker ${tag} grows to a search's results, never shrinks while typing`, !!wide && !!narrow && fits && narrow.box >= wide.box && cleared === before, { before, found: wide?.rows, grown: wide?.box, narrowed: narrow?.box, cleared });
          await shot(`picker-${tag}-search`);
        }
        note(`picker views ${tag}`, seen.map((p) => p && [p.view, p.rows, p.box]));
        await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await settle();
      }

      if (d.does.includes("harness")) {
        step(`harness ${tag}`);
        await app.run(STUB);
        await app.run(`(location.hash = '#/settings/models/codex', true)`);
        await app.until(`document.querySelectorAll('.us-page .hx-ver li[data-node]').length >= 2`, 20_000).catch(() => null);
        await app.run(`document.querySelector('.us-page .hx-ver')?.scrollIntoView({ block: 'center' })`).catch(() => null);
        await settle();
        const rows = await app.run(HARNESS);
        const bare = rows.flatMap((r) => r.lines).filter((l) => /^\d+$/.test(l));
        check(`harness versions ${tag}`, rows.length >= 2 && bare.length === 0 && rows.some((r) => r.lines.includes("v1")) && rows.some((r) => r.lines.includes("0.167.1")), rows);
        await shot(`harness-${tag}`);
      }

      if (d.does.includes("wiki")) {
        step(`wiki ${tag}`);
        await asked(`__pill.the().send("wiki.write", { project: ${J(project)}, slug: "ops/deploys/runbook", title: "Runbook", summary: "How a deploy goes", body: "# Runbook\\n\\nHow a deploy goes, step by step.", expected_version: 0, change_summary: "New doc" }).answer`).catch(() => null);
        await go({ kind: "wiki", slug: "ops/deploys/runbook" }, project);
        await app.until(`document.querySelectorAll('.wk .wk-read > .u-cr .u-cr-a').length >= 1`, 20_000).catch(() => null);
        await settle();
        const w = await app.run(WIKI);
        // A phone draws no trail: its bar holds the title and Back says the way up (Wiki.tsx, ruling 51).
        if (await app.run(`!!document.querySelector('.app.r27.phn')`)) note(`wiki trail ${tag}`, { parts: w.parts.length, back: await app.run(`[...document.querySelectorAll('.wk button, .wk a')].map((e) => e.getAttribute('aria-label') || '').find((l) => /^Back/.test(l)) ?? null`) });
        else check(`wiki trail ${tag}`, w.parts.length >= 1 && w.parts.every((p) => p.w >= 44 && p.h >= 44 && p.hit) && w.cross.length === 0, w);
        await shot(`wiki-${tag}`);
      }

      if (d.does.includes("onboard")) {
        step(`onboard ${tag}`);
        await app.run(`localStorage.setItem('pill.theme', 'dark'), true`);
        await to(mode);
        await app.run(`window.__pill.onboarding.open("welcome")`);
        await app.until(`!!document.querySelector('.onb .onb-bar-r')`, 15_000);
        await settle();
        const o = await app.run(ONBOARD);
        check(`onboarding theme ${tag}`, !!o && o.shown === (mode === "paper" ? "Light" : "Dark"), o);
        await shot(`onboarding-${tag}`);
        await app.run(`(window.__pill.onboarding.close?.(), true)`).catch(() => null);
      }
    }
  } catch (e) {
    check(`${d.name} ran to its end`, false, { error: String(e?.stack ?? e).slice(0, 1500) });
    await app.shot(join(out, `error-${d.name}.png`)).catch(() => null);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "audit.json"), `${J(audit, null, 1)}\n`);
console.log(failed ? `\n${failed} checks failed` : `\nall ${audit.filter((a) => !a.note).length} checks hold`);
process.exit(failed ? 1 : 0);
