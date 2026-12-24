// The live half of rtl-bidi-chevrons.test.mjs (itm_01MADYCBPSW7G1PF692D8NJ60M, waves/active #48844), and the pages
// rtl-bidi-shots.mjs pictures: the real app on the demo hub (`openApp`, the realistic seed), with a wiki page of
// English sentences, an inline code span and a fenced block, in a headless Chrome.
//
//   marks   Every sprite chevron, Back and Forward on the page (deliverables aside), measured left to right and then
//           right to left on the same page: where its tip points, from its glyph swapped for a dot at its tip and
//           then at its middle (so a mark's own transform, its svg's, its `<use>`'s and any ancestor's all count).
//           Right to left it points the mirror of its left-to-right way: a closed fold left, an open one still down,
//           Back right; turned twice it would point as left to right and is failed. A row whose chevron's ink a
//           `<use>` translate draws onto the column's end edge keeps that edge: its ink as far from the row's left
//           right to left as from its right left to right.
//   words   Mixed labels right to left: their characters in their own order (the first left of the last), their
//           line never turned (its own direction still rtl), and who asked ("Cobalt, Hive") in that order.
//   panes   A page's own side padding (`.app > .main`) mirrored: what it keeps left to right on its left it keeps right to
//           left on its right, and its end the same (a physical `padding-right` left beside the pane's logical start would
//           put a row on the window's edge).
//   code    A fenced block's lines and an inline code span left to right, the prose and the block's header right
//           to left.
//   shadow  A turn's changes drawn by @pierre/diffs: inside its shadow root (where the page's sheets never reach) the
//           code left to right, adopted from md/pierre.ts's SHADOW_CODE_LTR; a review note slotted into the lines
//           (`.chg .pzn`) right to left again.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { rows } from "./deliverables-seed.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());

export const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
export const MODES = [
  ["dark", "ink"],
  ["light", "paper"],
];
const COARSE = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const FINE = [
  { name: "hover", value: "hover" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "hover" },
  { name: "any-pointer", value: "fine" },
];

/** The wiki page the code probe and the pictures read: English sentences, an inline span, a fenced block. */
export const CODE_SLUG = "rtl/code-and-words";
const CODE_BODY = [
  "## Rolling back",
  "",
  "Run `npm run build` once, then deploy v2.4.1 to 3 machines. Each step takes 8 s.",
  "",
  "```ts",
  "const total = items.filter((x) => x.ok).length; // 14 of 20",
  "export function rollback(id: string): Promise<void> {",
  "  return hub.cmd(\"job.stop\", { id, at: Date.now() });",
  "}",
  "```",
  "",
  "Ask @sam_example or call +14155550100 if it fails.",
].join("\n");

/** Nothing read yet on this device (src/seen.ts): a fresh profile otherwise takes all that is older than its first load
 * as read, so the sidebar's unread count was drawn only when a seeded thread happened to be told after it. */
const UNREAD = `try { localStorage.setItem('pill.seen.threads', '{"base":0,"at":{}}'); } catch {}`;

/** Waits for the seed to come to rest: every realistic thread's first turn told, and `thread`'s own (a lean one, which
 * that line does not count). Until then rows sit under Working, and a thread may hold no changes yet. */
async function settled(app, thread, { ms = 240_000, signal = null } = {}) {
  const end = Date.now() + ms;
  const told = () => {
    const t = rows(app.hub, "thread").find((x) => x.id === thread);
    return !!t?.last_turn && !t.turn;
  };
  while (!(app.demoLog().includes("realistic: settled") && told())) {
    signal?.throwIfAborted();
    if (Date.now() > end) throw new Error(`the seed did not settle in ${ms / 1000} s: ${app.demoLog().slice(-1500)}`);
    await wait(500);
  }
}

/** The app, seeded at production density and at rest, every thread unread, plus the code page. `signal`: a test's own
 * (`openApp`'s). */
export async function openSeeded({ signal = null } = {}) {
  const app = await openApp({ realistic: true, signal });
  const project = app.world.projects[0];
  // The lean seed's first thread: a turn's changes, three files (gateway/gateway.yaml among them).
  const thread = app.world.threads[0];
  try {
    await settled(app, thread, { signal });
    // A new document: an address that differs by its hash alone (`at`) loads none, and the marks are read as one starts.
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: UNREAD });
    await app.run("window.__before = true");
    await app.send("Page.reload");
    await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  } catch (e) {
    await app.close?.();
    throw e;
  }
  try {
    cmd(app.hub, "wiki.write", { project, slug: CODE_SLUG, title: "Code and words", summary: "Rolling back in 3 steps.", body: CODE_BODY, expected_version: 0, change_summary: "New doc" });
  } catch (e) {
    console.log(`note: the code page was not written: ${String(e.message ?? e).slice(0, 200)}`);
  }
  // A task of this project's under an outcome, for that page's address: its pane keeps 16px at its start and none at its end.
  const item = rows(app.hub, "item").find((i) => i.project === project && i.outcome);
  const task = item ? `/p/${encodeURIComponent(project)}/o/${encodeURIComponent(item.outcome)}/i/${encodeURIComponent(item.id)}` : null;
  return { app, project, thread, task };
}

async function openCodePage(app) {
  if (await app.until(`!!document.querySelector('.pz-w [data-markdown=code-block] pre')`, 8_000).then(() => true, () => false)) return;
  const all = `[...document.querySelectorAll('.wk-ph .wk-back, .wk .wk-back, button')].find((e) => /All docs/.test(e.textContent) && e.getClientRects().length)`;
  if (await app.run(`!!(${all})`)) await app.run(`(${all}).click(), true`);
  const row = `[...document.querySelectorAll('.wk-row, .wkm-pl, a, button')].find((e) => e.textContent.trim() === 'Code and words' && e.getClientRects().length)`;
  // Its folder ("Rtl") folded: opened first.
  const folder = `[...document.querySelectorAll('.wk-row, button')].find((e) => e.textContent.trim() === 'Rtl' && e.getClientRects().length)`;
  await app.until(`!!(${row}) || !!(${folder})`, 20_000);
  if (!(await app.run(`!!(${row})`))) await app.run(`(${folder}).click(), true`);
  await app.until(`!!(${row})`, 10_000);
  await app.run(`(${row}).click(), true`);
  await app.until(`!!document.querySelector('.pz-w [data-markdown=code-block] pre')`, 20_000);
}

export async function at(app, view, mode, hash) {
  await app.send("Emulation.setTouchEmulationEnabled", view.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: view.finger ? COARSE : FINE });
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#${hash}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(1200);
}

export const setDir = (app, rtl) => app.run(`(${rtl ? "document.documentElement.dir = 'rtl'" : "document.documentElement.removeAttribute('dir')"}, true)`);

/** What the thread's page holds instead of its changes, and what its machine answers when asked for them now. */
const changesNow = (app, thread) =>
  app
    .run(`(async () => {
      const t = __pill.the().row('thread', ${J(thread)});
      const c = document.querySelector('.th .chg');
      const asked = await Promise.race([
        __pill.the().changes(${J(thread)}).then((g) => g.files.length + ' files', (e) => String(e?.message ?? e)),
        new Promise((r) => setTimeout(() => r('no answer in 5 s'), 5000)),
      ]);
      return { turn: !!t?.turn, told: !!t?.last_turn, card: c?.querySelector('.chh')?.textContent ?? null, files: c?.querySelectorAll('.pzfl > .pz-d').length ?? 0, asked };
    })()`)
    .catch((e) => String(e?.message ?? e));
/** A turn's changes with a review note on a changed line: its first file opened to its patch in diffs' shadow root. */
const NOTE = "Check this range against the edge before 14 shards move.";
async function openChanges(app, project, thread) {
  await app.run(`(__pill.drafts.note(${J(thread)}, ${J(NOTE)}, { path: "gateway/gateway.yaml", line: 4 }), __pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } }), true)`);
  await app.until(`document.querySelectorAll('.th .chg .pzfl > .pz-d').length === 3`, 20_000).catch(async (e) => {
    throw new Error(`${J(await changesNow(app, thread))} ${e.message}`);
  });
  const row = `document.querySelector('.th .chg .pzfl > .pz-d:first-child')`;
  await app.run(`(() => { const b = ${row}.querySelector('.cfx'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
  await app.until(`!!${row}.querySelector('diffs-container [data-annotation-slot] .pzn') && !!${row}.querySelector('diffs-container')?.shadowRoot?.querySelector('pre [data-code], pre[data-overflow] [data-line]')`, 20_000);
}

/** Marks a sheet of their own turns right to left (an update's fold, a detail page's row), in the app's own styles: the
 * seed draws neither, so their markup (Updates.tsx, DetailParts.tsx) is put on the page. The open fold points down. */
async function ownMarks(app) {
  await app.run(`(() => {
    const chev = (c) => '<svg class="ic s ' + c + '" viewBox="0 0 24 24"><use href="#i-chev"></use></svg>';
    const fold = (open) => '<details class="pfn-g upw-c"' + (open ? ' open' : '') + '><summary>' + chev('pfn-cv') + '</summary></details>';
    const d = document.createElement('div');
    d.className = 'plc';
    d.style.cssText = 'position:fixed;inset:100px auto auto 100px;z-index:9999;width:320px';
    d.innerHTML = '<section class="upw own-mark">' + fold(false) + '</section><section class="upw">' + fold(true) + '</section><div class="nvc own-mark"><button type="button" class="an c1 ang nvr"><span class="nvn">Row</span>' + chev('nvv') + '</button></div>';
    document.body.append(d);
    return true;
  })()`);
}

async function openAsk(app) {
  await app.run(`(document.querySelector('.akr[data-ask], .akr .ar[data-ask], .mbi-face[data-ask], .mbi-r .mbi-face').click(), true)`);
  await app.until(`!!document.querySelector('.akv-t')`, 20_000);
}

/** In the page: each page pane's side padding as drawn. */
const PANES = `[...document.querySelectorAll('.app > .main')].filter((m) => m.getClientRects().length).map((m) => { const c = getComputedStyle(m); return { name: [...m.classList].join('.'), left: parseFloat(c.paddingLeft), right: parseFloat(c.paddingRight) }; })`;
/** Right to left against left to right: each pane's start and end padding on the other side. */
export function comparePanes(ltr, rtl, where) {
  const bad = [];
  if (ltr.length !== rtl.length) bad.push(`${where}: ${ltr.length} panes left to right, ${rtl.length} right to left`);
  rtl.forEach((r, i) => {
    const l = ltr[i];
    if (l && (Math.abs(r.right - l.left) > 0.5 || Math.abs(r.left - l.right) > 0.5)) bad.push(`${where}: the pane .${r.name} keeps ${r.left} and ${r.right} right to left (left, right), ${l.left} and ${l.right} left to right: not mirrored`);
  });
  return bad;
}

/** The surfaces: where each goes, what it waits for, which labels it reads. */
export const SURFACES = (project, thread, task = null) => [
  { name: "places", hash: "/settings/places", ready: ".plc2 .nds > li", words: [".plc2 .ndf-v", ".plc2 .pmeta > span", ".plc2 .pnm-h .one"] },
  {
    name: "inbox",
    hash: "/inbox",
    ready: ".akr, .mbi-r",
    words: [".akr .akr-t > .pal-t", ".akr .akr-at", ".akr .akr-g", ".akr .akr-wt", ".sb-unread", ".mbi-who", ".mbi-t > .pal-t", ".mbi-t:not(:has(.pal-t))", ".mbi-gist", ".mbi-at", ".mbi-wt"],
    // What must be there to be read: an ask behind its thread, and the sidebar's unread count where there is a sidebar.
    must: (view) => (view.name === "phone" ? [".mbi-t > .pal-t", ".mbi-wt", ".mbi-gist"] : [".akr .akr-t > .pal-t", ".akr .akr-wt", ".akr .akr-g", ".sb-unread"]),
    who: true,
  },
  { name: "assistant", hash: "/assistant/approved", ready: ".ait", words: [".ait .anm", ".ait .al2", ".ait .aat"] },
  { name: "settings-general", hash: "/settings/general", ready: ".us-rows", words: [".us-row-s", ".us-row-v", ".dpd"] },
  // By its address (its slug's `/` encoded, as route.ts writes it); else opened from its wiki's tree.
  { name: "wiki-code", hash: `/p/${encodeURIComponent(project)}/wiki/${encodeURIComponent(CODE_SLUG)}`, ready: ".wk, .pz-w", words: [".wk-sum"], must: () => [".wk-sum"], code: true, open: openCodePage },
  { name: "home", hash: "/", ready: ".app > .col, .app", words: [] },
  { name: "changes", hash: "/", ready: ".app", words: [".chg .pzn.mine > span"], shadow: true, open: (app) => openChanges(app, project, thread), probeOnly: true },
  { name: "kit-code", hash: "/", ready: ".app", words: [], kit: true, probeOnly: true },
  // An ask open from the Inbox: its place among the others ("1 of 27"), where the view draws the stepper.
  { name: "ask", hash: "/inbox", ready: ".akr, .mbi-r", words: [".akv-pos", ".akv-t"], must: () => [".akv-t"], open: openAsk, probeOnly: true },
  // An overview's parts (glance/Glance.tsx), Home's and a project's: each part's way to all of it ends in a chevron.
  { name: "overview", hash: "/overview", ready: ".gl-more", words: [], must: () => [".gl-more > .ic"], mark: "gl-more", probeOnly: true },
  { name: "project-overview", hash: `/p/${encodeURIComponent(project)}/overview`, ready: ".gl-more", words: [], must: () => [".gl-more > .ic"], mark: "gl-more", probeOnly: true },
  { name: "own-marks", hash: "/", ready: ".app", words: [], open: ownMarks, must: () => [".own-mark .pfn-cv", ".own-mark .nvv"], mark: "own-mark", marks: 2, probeOnly: true },
  // An outcome with a task open, for its pane alone: 16px at its start and none at its end, so a mirror shows.
  { name: "outcome", hash: task ?? "/", ready: ".app > .main.s10e.tko", words: [], panesOnly: true, uneven: (view) => view.name !== "phone", probeOnly: true },
];

/** In the page: every directional mark's tip vector, ink box and row box (marks kept in `__rtlMarks` for the pair). */
const MARKS = (first) => `(() => {
  // Each glyph's tip and its middle, in its own viewBox's units.
  const TIPS = { 'i-chev': [15, 12, 12, 12], 'i-forward': [16, 12, 12, 12], 'i-back': [8, 12, 12, 12], 'i-arrow-l': [4.5, 12, 12, 12], 'bi-back': [5.5, 8, 8, 8] };
  if (!document.getElementById('rtl-probe-still')) {
    const st = document.createElement('style');
    st.id = 'rtl-probe-still';
    st.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
    document.head.append(st);
  }
  if (${first}) window.__rtlMarks = [...document.querySelectorAll('svg > use')].filter((u) => TIPS[(u.getAttribute('href') || '').slice(1)] && u.parentElement.getClientRects().length && u.parentElement.checkVisibility({ visibilityProperty: true, opacityProperty: false }) && !u.parentElement.closest('[class^="dlv"], [class*=" dlv"]'));
  const uses = window.__rtlMarks.filter((u) => u.isConnected);
  const syms = Object.keys(TIPS).map((id) => document.getElementById(id)).filter(Boolean);
  const saved = syms.map((s) => s.innerHTML);
  const centre = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const at = (pick) => {
    syms.forEach((s) => { const [x, y] = pick(s.id); s.innerHTML = '<rect x="' + (x - 0.5) + '" y="' + (y - 0.5) + '" width="1" height="1"/>'; });
    return uses.map((u) => centre(u.getBoundingClientRect()));
  };
  let tip, mid;
  try { tip = at((id) => TIPS[id]); mid = at((id) => TIPS[id].slice(2)); } finally { syms.forEach((s, i) => (s.innerHTML = saved[i])); }
  const name = (el) => { const p = []; for (let a = el; a && a !== document.body && p.length < 4; a = a.parentElement) p.push(a.tagName.toLowerCase() + (a.classList.length ? '.' + [...a.classList].slice(0, 3).join('.') : '')); return p.reverse().join('>'); };
  return { syms: syms.length, marks: uses.map((u, i) => {
    const svg = u.parentElement, b = u.getBoundingClientRect(), row = (svg.closest('li') ?? svg.parentElement).getBoundingClientRect();
    return { i: window.__rtlMarks.indexOf(u), href: u.getAttribute('href'), name: name(svg), v: [tip[i][0] - mid[i][0], tip[i][1] - mid[i][1]], box: [b.left, b.right], row: [row.left, row.right], edge: !!svg.closest('.us-row-e, .us-row-go, li.ndr-p .an') };
  }) };
})()`;

/** Each mark right to left against itself left to right: its tip mirrored, and an edge row's ink on the mirrored edge. */
export function compareMarks(ltr, rtl, where) {
  const bad = [];
  const by = new Map(ltr.marks.map((m) => [m.i, m]));
  for (const r of rtl.marks) {
    const l = by.get(r.i);
    if (!l) continue;
    const [lx, ly] = l.v, [rx, ry] = r.v;
    const tag = `${where} ${r.href} ${r.name}`;
    if (Math.abs(lx) > 0.75) {
      if (Math.sign(rx) !== -Math.sign(lx) || Math.abs(rx + lx) > 1 || Math.abs(ry - ly) > 1) bad.push(`${tag}: points (${rx.toFixed(1)}, ${ry.toFixed(1)}) right to left, (${lx.toFixed(1)}, ${ly.toFixed(1)}) left to right: not mirrored${Math.sign(rx) === Math.sign(lx) ? " (turned twice, or never)" : ""}`);
    } else if (Math.abs(rx) > 0.75 || Math.abs(ry - ly) > 1) bad.push(`${tag}: points (${rx.toFixed(1)}, ${ry.toFixed(1)}) right to left, (${lx.toFixed(1)}, ${ly.toFixed(1)}) left to right: an up or down mark turned`);
    if (r.edge) {
      const fromLeft = r.box[0] - r.row[0], fromRight = l.row[1] - l.box[1];
      if (Math.abs(fromLeft - fromRight) > 1) bad.push(`${tag}: its ink ${fromLeft.toFixed(1)}px from the row's left right to left, ${fromRight.toFixed(1)}px from its right left to right: off the end edge`);
    }
  }
  return bad;
}

/** In the page, right to left: each label's characters in their own order, its line not turned. */
const WORDS = (sels) => `(() => {
  const RTLCH = /[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFF]/;
  const out = { read: 0, by: {}, bad: [] };
  const seen = (el) => el.getClientRects().length && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  for (const sel of ${J(sels)}) {
    for (const el of [...document.querySelectorAll(sel)].filter(seen).slice(0, 24)) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.parentElement.closest('.sr, .u-sr, svg, [aria-hidden=true] .sr') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      const nodes = [];
      for (let t = walk.nextNode(); t; t = walk.nextNode()) if (t.textContent.trim()) nodes.push(t);
      if (!nodes.length) continue;
      const text = nodes.map((t) => t.textContent).join('');
      if (RTLCH.test(text) || !/[A-Za-z0-9]/.test(text) || text.trim().length < 2) continue;
      const a = nodes[0], z = nodes[nodes.length - 1];
      const ai = a.textContent.search(/\\S/), zi = z.textContent.length - (z.textContent.length - z.textContent.trimEnd().length) - 1;
      const rect = (t, i) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); return [...r.getClientRects()].find((x) => x.width > 0); };
      const fa = rect(a, ai), fz = rect(z, zi);
      if (!fa || !fz) continue;
      const dir = getComputedStyle(el).direction;
      const label = sel + ' "' + text.trim().replace(/\\s+/g, ' ').slice(0, 48) + '"';
      out.read++;
      out.by[sel] = (out.by[sel] ?? 0) + 1;
      if (dir !== 'rtl') out.bad.push(label + ': its line turned ' + dir);
      // One line: the first character left of the last, as the words read.
      if (Math.abs(fa.top - fz.top) < 2 && !(fa.left < fz.left)) out.bad.push(label + ': out of order (first at ' + Math.round(fa.left) + ', last at ' + Math.round(fz.left) + ')');
    }
  }
  return out;
})()`;

/** In the page, right to left: who asked reads "Project, Role", on its line's start edge. */
const WHO = `(() => {
  const out = { read: 0, bad: [] };
  for (const l2 of [...document.querySelectorAll('.akr .l2')].filter((e) => e.getClientRects().length).slice(0, 24)) {
    const p = l2.querySelector('.akp-n'), w = l2.querySelector('.akr-who'), by = l2.querySelector('.akr-by');
    if (!p || !w || !w.textContent.trim() || !by) continue;
    out.read++;
    const pr = p.getBoundingClientRect(), wr = w.getBoundingClientRect(), br = by.getBoundingClientRect(), lr = l2.getBoundingClientRect();
    const label = '"' + l2.textContent.trim().slice(0, 40) + '"';
    if (getComputedStyle(l2).direction !== 'rtl') out.bad.push(label + ': the line turned');
    if (!(pr.left < wr.left)) out.bad.push(label + ': the role before the project');
    if (Math.abs(lr.right - parseFloat(getComputedStyle(l2).paddingRight) - br.right) > 1.5) out.bad.push(label + ': off the line\\'s start edge (' + Math.round(br.right) + ' of ' + Math.round(lr.right) + ')');
  }
  return out;
})()`;

/** In the page, right to left: code left to right, prose and the block's header right to left. */
const CODE = `(() => {
  const d = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).direction + '/' + getComputedStyle(e).unicodeBidi : null; };
  return {
    pre: d('.pz-w [data-markdown=code-block] pre'),
    inline: d('.pz-w :not(pre) > [data-markdown=code]'),
    header: d('.pz-w [data-markdown=code-header]'),
    prose: d('.pz-w > p'),
  };
})()`;

/** In the page, right to left: a diffs view's code in its shadow root, and a review note slotted into it. */
const SHADOW = `(() => {
  const d = document.querySelector('.th .chg diffs-container');
  // The code itself, never a stand-in: no pre > [data-code] reads as none (Review 2 Minor #3).
  const code = d?.shadowRoot?.querySelector('pre > [data-code]');
  const note = document.querySelector('.th .chg .pzn');
  const c = (e) => (e ? getComputedStyle(e).direction + '/' + getComputedStyle(e).unicodeBidi : null);
  return { root: getComputedStyle(document.documentElement).direction, code: c(code), pre: c(d?.shadowRoot?.querySelector('pre')), note: c(note) };
})()`;

/** In the page, right to left: code blocks (the markup their components draw, under the app's own sheets) with one short
 *  line and one wider than the block: each opens at scroll 0 on its lines' starts, the short line inside its box, its
 *  head or status line right to left (Review 2 P2-A, #48844 item 10). `plain`: kit/Code.tsx as most places draw it, its
 *  long line scrolling, wrapped on the phone (unified.css). `program`: an ask's program listing (`.rbk-prog`,
 *  ask-view.css), never wrapped. `command`: a command in a message (jobs/Play.tsx), never wrapped until asked. `output`:
 *  what it printed (jobs/Output.tsx), always wrapped. `channel`, `integration`, `toast`: what a program said, raw, under
 *  Details (ConnectStep.tsx, integrations/parts.tsx, kit/Toast.tsx), wrapped; the channel's own sheet comes with its
 *  wizard (setup.css), so before that its long line scrolls. */
const KIT_CODE = `(() => {
  const LONG = 'npm run build &amp;&amp; deploy --to staging --region eu-central-1 --wait --timeout 900 # a line far wider than the block';
  const lines = '<span data-short>ok</span>\\n<span>' + LONG + '</span>';
  const kit = '<figure class="u-code u-kit"><div class="u-code-h"><span class="u-code-t"><span class="u-code-n">deploy.sh</span></span></div>'
    + '<div class="u-code-b" tabindex="0" role="group" aria-label="deploy.sh"><pre><code>' + lines.replace(/<span/g, '<span class="u-code-l"') + '</code></pre></div></figure>';
  const read = (cls, html, box, head) => {
    const host = document.createElement('div');
    host.className = cls;
    host.style.cssText = 'position:fixed;inset:16px auto auto 16px;width:280px;z-index:50';
    host.innerHTML = html;
    document.querySelector('.bd').append(host);
    try {
      const b = host.querySelector(box), sr = host.querySelector('[data-short]').getBoundingClientRect();
      const left = b.getBoundingClientRect().left + b.clientLeft, right = left + b.clientWidth;
      return {
        dir: getComputedStyle(b).direction + '/' + getComputedStyle(b).unicodeBidi,
        header: getComputedStyle(host.querySelector(head)).direction,
        wraps: getComputedStyle(b.matches('pre') ? b : b.querySelector('pre')).whiteSpace === 'pre-wrap',
        over: b.scrollWidth - b.clientWidth,
        scrollLeft: b.scrollLeft,
        inside: sr.width > 0 && sr.left >= left - 0.5 && sr.right <= right + 0.5,
        fromLeft: Math.round(sr.left - left),
      };
    } finally {
      host.remove();
    }
  };
  return {
    plain: read('rtl-probe-kit', kit, '.u-code-b', '.u-code-h'),
    program: read('rtl-probe-kit rbk rbk-prog', kit, '.u-code-b', '.u-code-h'),
    command: read('rtl-probe-kit', '<div class="cbk"><div class="cbhd"><span class="cbl">sh</span></div><pre class="cbc" role="group"><code>' + lines + '</code></pre></div>', '.cbc', '.cbhd'),
    output: read('rtl-probe-kit', '<div class="jo" data-state="done"><pre class="jop" tabindex="0">' + lines + '</pre><div class="jos"><span class="jst done">Done</span></div></div>', '.jop', '.jos'),
    channel: read('rtl-probe-kit', '<details open><summary>Details</summary><pre class="uw-raw">' + lines + '</pre></details>', '.uw-raw', 'summary'),
    integration: read('rtl-probe-kit', '<details class="um-int-why" open><summary class="um-int-why-t"><span>Details</span></summary><pre class="um-int-why-raw">' + lines + '</pre></details>', '.um-int-why-raw', 'summary'),
    toast: read('rtl-probe-kit', '<p>Details</p><div class="u-toast-details-code-wrap"><pre class="u-toast-details-code">' + lines + '</pre></div>', '.u-toast-details-code', 'p'),
  };
})()`;

/** Every surface at the desktop, the tablet and the phone, Ink: the failures, each said. `only`: that surface, or those, alone. `signal`: the test's. */
export async function runProbes({ only = null, signal = null } = {}) {
  const { app, project, thread, task } = await openSeeded({ signal });
  const failures = [];
  const said = (s) => console.log(s);
  try {
    for (const view of VIEWS) {
      for (const s of SURFACES(project, thread, task).filter((x) => !only || [only].flat().includes(x.name))) {
        const where = `${s.name} ${view.name}`;
        try {
          await at(app, view, "ink", s.hash);
          await setDir(app, false);
          await app.until(`!!document.querySelector(${J(s.ready)})`, 20_000).catch(() => said(`note: ${where}: ${s.ready} not seen`));
          if (s.open) await s.open(app);
          await wait(400);
          // What it must read, waited for: the seed is at rest and unread (`openSeeded`), so once drawn it stays.
          for (const m of s.must?.(view) ?? [])
            for (let i = 0; i < 5 && !(await app.until(`!!document.querySelector(${J(m)})`, 15_000).then(() => true, () => false)); i++) {
              await at(app, view, "ink", s.hash);
              if (s.open) await s.open(app);
            }
          const ltrPanes = await app.run(PANES);
          if (s.panesOnly) {
            await setDir(app, true);
            await wait(300);
            const rtlPanes = await app.run(PANES);
            said(`${where}: panes ${J(rtlPanes)}`);
            if (!rtlPanes.length) failures.push(`${where}: no page pane drawn`);
            if (s.uneven?.(view) && !ltrPanes.some((p) => Math.abs(p.left - p.right) > 1)) failures.push(`${where}: no pane with uneven sides to mirror: ${J(ltrPanes)}`);
            failures.push(...comparePanes(ltrPanes, rtlPanes, where));
            continue;
          }
          const ltr = await app.run(MARKS(true));
          await setDir(app, true);
          await wait(300);
          const rtl = await app.run(MARKS(false));
          said(`${where}: ${rtl.marks.length} marks (${rtl.syms} glyphs), ${rtl.marks.filter((m) => m.edge).length} on an edge row`);
          failures.push(...compareMarks(ltr, rtl, where));
          if (s.mark) {
            const mine = rtl.marks.filter((m) => m.name.includes(s.mark));
            said(`${where}: .${s.mark} ${J(mine.map((m) => ({ href: m.href, points: m.v[0] < 0 ? "left" : "right" })))}`);
            if (mine.length < (s.marks ?? 1) || mine.some((m) => m.v[0] >= 0)) failures.push(`${where}: a .${s.mark} mark not pointing left right to left (${mine.length} read)`);
          }
          failures.push(...comparePanes(ltrPanes, await app.run(PANES), where));
          if (s.words.length) {
            const w = await app.run(WORDS(s.words));
            said(`${where}: ${w.read} labels read ${J(w.by)}`);
            for (const m of s.must?.(view) ?? []) if (!w.by[m]) failures.push(`${where}: no ${m} on the page to read`);
            failures.push(...w.bad.map((b) => `${where}: ${b}`));
          }
          if (s.who) {
            const w = await app.run(WHO);
            said(`${where}: ${w.read} who-asked lines read`);
            failures.push(...w.bad.map((b) => `${where}: ${b}`));
          }
          if (s.code) {
            const c = await app.run(CODE);
            said(`${where}: code ${J(c)}`);
            if (c.pre && c.pre !== "ltr/isolate") failures.push(`${where}: a fenced block's lines ${c.pre}`);
            if (c.inline && c.inline !== "ltr/isolate") failures.push(`${where}: an inline code span ${c.inline}`);
            if (c.header && !c.header.startsWith("rtl")) failures.push(`${where}: a fenced block's header ${c.header}`);
            if (c.prose && !c.prose.startsWith("rtl")) failures.push(`${where}: prose ${c.prose}`);
            if (!c.pre) failures.push(`${where}: no fenced block drawn`);
          }
          if (s.kit) {
            const kit = await app.run(KIT_CODE);
            said(`${where}: kit code ${J(kit)}`);
            for (const [kind, k] of Object.entries(kit)) {
              const what = `${where}: a code block (${kind})`;
              if (k.dir !== "ltr/isolate") failures.push(`${what}: its scroller ${k.dir}`);
              if (k.header !== "rtl") failures.push(`${what}: its header ${k.header}`);
              // Where the long line scrolls it really does, so scroll 0 means something.
              const wraps = ["output", "integration", "toast"].includes(kind) || (kind === "channel" && k.wraps) || (kind === "plain" && view.name === "phone");
              if (k.wraps !== wraps || (wraps ? k.over > 1 : k.over <= 1)) failures.push(`${what}: its long line should ${wraps ? "wrap" : "scroll"}: ${J(k)}`);
              // 12px of the block's own padding before a line, no more.
              if (k.scrollLeft !== 0 || !k.inside || k.fromLeft > 24) failures.push(`${what}: does not open on its lines' starts: ${J(k)}`);
            }
          }
          if (s.shadow) {
            const sh = await app.run(SHADOW);
            said(`${where}: shadow ${J(sh)}`);
            if (sh.root !== "rtl") failures.push(`${where}: the page not right to left (${sh.root})`);
            if (sh.code !== "ltr/isolate") failures.push(`${where}: a change's code (pre > [data-code]) in diffs' shadow root ${sh.code}`);
            if (sh.pre !== "ltr/isolate") failures.push(`${where}: a change's pre in diffs' shadow root ${sh.pre}`);
            if (!sh.note || !sh.note.startsWith("rtl")) failures.push(`${where}: a review note slotted into the lines ${sh.note}`);
          }
        } catch (e) {
          failures.push(`${where}: ${String(e.message ?? e).slice(0, 240)}`);
        } finally {
          await setDir(app, false).catch(() => {});
        }
      }
    }
  } finally {
    await app.close?.();
  }
  return failures;
}
