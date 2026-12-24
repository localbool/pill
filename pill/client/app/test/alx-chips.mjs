// What a creating call made, drawn as chips under its line (`.al .alx`, inline-composer.css; Thread.tsx `Made`), seeded
// and measured on the real app: the owner's report (iPad Pro 1376x1032, Dark: "Reduce gap between the two lines") of
// three filed tasks whose chips wrap onto a second line 20px below the first. Shared by alx-chips-geometry.test.mjs
// (which holds the numbers) and alx-chips-shots.mjs (the 4-Layer gate's pictures, before and after).
//
// The seed: three real tasks filed under the demo's first outcome and closed, then a thread told in the action language
// (demo/seed.mjs `actionLanguageWork`, untouched) whose "Filed task" line names the first. Its detail is the hub's; the
// page's one read of it is given the two other tasks' ids too (`WIDEN`), as a bulk filing's output names every task it
// made, so the line's chips are the three real, resolving tasks.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The surfaces the spec names: a mouse, the iPad with its trackpad, the iPad portrait and the phone with a finger. */
export const VIEWS = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "ipad-trackpad", width: 1376, height: 1032, touch: true, trackpad: true },
  { name: "tablet-portrait", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];

/**
 * The iPad with its keyboard's trackpad, said at Chrome's launch (as message-actions-geometry.mjs): a coarse first
 * pointer, a fine one that hovers beside it. CDP's emulated media takes no pointer, so its view runs in a Chrome of its own.
 */
export const TRACKPAD_FLAGS = ["--blink-settings=primaryHoverType=1,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=6"];

/** Three tasks as the owner's screenshot has them: long enough that two share a line and the third wraps. */
export const TASK_TITLES = [
  "Reduce the coarse wrapped row gap on action-created entity chips",
  "Capture iPad trackpad Dark and Light screenshots for the chip wave",
  "Hold every wrapped chip row to a finger's 44px reach without overlap",
];

/** The coarse rules as they stood before the fix (21.5px chips, rows 20px apart), laid over the built CSS. */
export const PRE_FIX_CSS = "@media (pointer:coarse){.al .alx{gap:6px !important;row-gap:20px !important}.al .alx>.ech{min-height:auto !important;padding:1px 7px 1px 5px !important;border-radius:6px !important}}";
/** Option B, for the owner to compare (never committed): 32px chips, rows 12px apart. */
export const OPTION_B_CSS = "@media (pointer:coarse){.al .alx{row-gap:12px !important;column-gap:8px !important}.al .alx>.ech{min-height:32px !important;padding:3px 9px 3px 7px !important;border-radius:7px !important}}";

const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
/** A command to the hub as the member; a refusal is its answer, never a throw. */
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 500) };
  }
};

/** Three closed tasks and a thread whose filed-task line names the first, its turn ended. `{ thread, tasks }`. */
export async function seedAlx(app) {
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent) ?? rows(app.hub, "outcome").find((o) => !o.parent);
  if (!outcome) throw new Error("no outcome in the demo's seed to file the tasks under");
  const tasks = TASK_TITLES.map((title) => {
    const filed = cmd(app.hub, "item.file", { project: outcome.project, outcome: outcome.id, title, closes_on: { kind: "manual" } });
    const id = filed?.result?.output?.item;
    if (!id) throw new Error(`item.file: ${J(filed).slice(0, 400)}`);
    const closed = cmd(app.hub, "item.close", { item: id, proof: { kind: "manual", note: "Done." } });
    if (closed.ok === false) throw new Error(`item.close: ${J(closed).slice(0, 400)}`);
    return { id, title };
  });
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Chip rows", harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const thread = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(`Show me the action language ${tasks[0].id}`)} }).answer`);
  if (!sent.ok) throw new Error(J(sent));
  await app.until(`(__pill.the().thread(${J(thread)})?.pieces ?? []).some((p) => p.entry?.text === 'All set.')`, 60_000);
  await app.until(`!__pill.the().row('thread', ${J(thread)})?.turn && __pill.the().row('thread', ${J(thread)})?.state !== 'running'`, 60_000);
  return { thread, tasks };
}

/** The page's read of the filed-task line's detail, given every task's id (a bulk filing's output). Once per page. */
const WIDEN = (tasks) => `(() => {
  const p = __pill.the();
  if (p.__alxWiden) return true;
  p.__alxWiden = true;
  const ids = ${J(tasks.map((t) => t.id))};
  const detail = p.detail.bind(p);
  p.detail = (t, seq) => detail(t, seq).then((d) => {
    const out = d && typeof d.output === 'string' ? d.output : '';
    if (!out.includes(ids[0]) || out.includes(ids[1])) return d;
    return { ...d, output: JSON.stringify({ output: { kind: 'done', rows: ids.map((id) => ({ id })) } }) };
  });
  return true;
})()`;

const turnOf = `[...document.querySelectorAll('.th article.ag')].find((a) => a.textContent.includes('Reads, edits and tests are done'))`;
/** The `.alx` holding the seeded tasks' chips. */
export const ALX = (tasks) => `[...document.querySelectorAll('.al .alx')].find((x) => x.textContent.includes(${J(tasks[0].title.slice(0, 24))}))`;
const settle = (app) => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
const touched = new WeakSet();

/**
 * The view as `view` says (its size, a finger or not; a trackpad's pointer is its Chrome's), the page loaded in `mode`
 * (`ink` or `paper`), the thread opened and its run unfolded, the chips' line in the middle of the list. `css`: rules
 * laid over the built CSS first (PRE_FIX_CSS, OPTION_B_CSS).
 */
export async function openAlx(app, { thread, tasks }, view, { mode = "ink", css = "" } = {}) {
  if (!view.touch && touched.has(app)) {
    // Touch emulation turned off drops the launch flags' mouse (Chrome 151): a fresh tab has them again.
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    touched.delete(app);
    await app.renew();
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
  if (view.touch && !view.trackpad && !touched.has(app)) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched.add(app);
  }
  // A mark on the page now: the page waited for is the new one, never this one still drawn in the same mode.
  await app.run(`(window.__alxOld = true)`).catch(() => {});
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`!window.__alxOld && typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(WIDEN(tasks));
  if (css) await app.run(`(() => { const s = document.createElement('style'); s.id = 'alx-override'; s.textContent = ${J(css)}; document.head.append(s); return true; })()`);
  // Away and back: a thread the page opened itself on load drew its line before the read was widened.
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  await sleep(200);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!${turnOf}`, 30_000);
  await app.until(`!!${turnOf}?.querySelector('.btw:not(.btw-one):not([data-internal]) .wkh .fold')`, 15_000);
  await app.run(`${turnOf}.querySelector('.btw:not(.btw-one):not([data-internal]) .wkh .fold').click()`);
  await app.until(`(${ALX(tasks)})?.querySelectorAll(':scope > .ech').length === ${tasks.length}`, 20_000);
  // Its chips' titles in, then held in the middle three reads running (an opened thread keeps its list at its end a moment).
  await app.until(`(() => { const x = ${ALX(tasks)}; return !!x && ${J(tasks.map((t) => t.title.slice(0, 16)))}.every((w) => x.textContent.includes(w)); })()`, 20_000);
  let held = 0;
  for (let i = 0; i < 20 && held < 3; i++) {
    const inside = await app.run(`(() => { const e = ${ALX(tasks)}; const s = e.closest('.msgs'); const a = s ? s.getBoundingClientRect() : { top: 0, bottom: innerHeight }; const r = e.getBoundingClientRect(); const mid = (a.top + a.bottom) / 2; if (r.top >= a.top + 40 && r.bottom + 40 <= a.bottom && Math.abs((r.top + r.bottom) / 2 - mid) < 120) return true; e.scrollIntoView({ block: 'center' }); return false; })()`);
    held = inside ? held + 1 : 0;
    await sleep(250);
  }
  await settle(app);
  await sleep(300);
}

/**
 * The chips' line as drawn, in CSS px rounded to a tenth: the pointer's media, the container's gaps, each chip's box,
 * its rows (by top) with the space between them (`gaps`: a row's top less the row above's bottom) and their centres'
 * pitch, the finger's probes (`probes`: what 21px above and below each chip's centre hits, by `.ech`), whether each chip
 * lies wholly inside every clipping ancestor and the page has no sideways overflow, and the space to what follows the line.
 */
export const GEOMETRY = (tasks) => `(() => {
  const n = (v) => Math.round(v * 10) / 10;
  const x = ${ALX(tasks)};
  const cs = getComputedStyle(x);
  const chips = [...x.querySelectorAll(':scope > .ech')];
  const clipOf = (el) => {
    let c = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let e = el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflowX === 'visible' && s.overflowY === 'visible' && s.contain.indexOf('paint') < 0) continue;
      const b = e.getBoundingClientRect();
      c = { left: Math.max(c.left, b.left), top: Math.max(c.top, b.top), right: Math.min(c.right, b.right), bottom: Math.min(c.bottom, b.bottom) };
    }
    return c;
  };
  const boxes = chips.map((c, i) => {
    const r = c.getBoundingClientRect(), s = getComputedStyle(c), clip = clipOf(c);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = (y) => { const e = document.elementFromPoint(cx, y); const h = e && e.closest('.ech'); return h === c ? 'self' : h ? 'chip ' + chips.indexOf(h) : e ? ((e.closest('[class]') && e.closest('[class]').getAttribute('class').split(' ')[0]) || e.tagName) : null; };
    return { i, l: n(r.left), t: n(r.top), r: n(r.right), b: n(r.bottom), h: n(r.height), w: n(r.width), radius: s.borderTopLeftRadius, pad: s.padding,
      whole: r.left >= clip.left - 1 && r.top >= clip.top - 1 && r.right <= clip.right + 1 && r.bottom <= clip.bottom + 1,
      up: hit(cy - 21), down: hit(cy + 21), mid: hit(cy) };
  });
  const lines = [];
  for (const b of boxes) { const row = lines.find((l) => Math.abs(l.t - b.t) < 4); if (row) { row.chips.push(b.i); row.b = Math.max(row.b, b.b); } else lines.push({ t: b.t, b: b.b, chips: [b.i] }); }
  lines.sort((a, b) => a.t - b.t);
  const gaps = lines.slice(1).map((l, i) => n(l.t - lines[i].b));
  const pitch = lines.slice(1).map((l, i) => n((l.t + l.b) / 2 - (lines[i].t + lines[i].b) / 2));
  const line = x.closest('.al');
  const next = line && line.nextElementSibling;
  const nr = next && next.getBoundingClientRect();
  const se = document.scrollingElement;
  return {
    coarse: matchMedia('(pointer: coarse)').matches, hover: matchMedia('(hover: hover)').matches, anyHover: matchMedia('(any-hover: hover)').matches,
    rowGap: parseFloat(cs.rowGap), colGap: parseFloat(cs.columnGap), margin: cs.margin,
    chips: boxes, rows: lines.map((l) => l.chips), gaps, pitch,
    overflow: n(Math.max(se.scrollWidth - se.clientWidth, x.scrollWidth - x.clientWidth)),
    next: next ? { cls: String(next.className).split(' ')[0], gap: n(nr.top - lines.at(-1).b) } : null,
  };
})()`;

/**
 * What the coarse contract says of a measure, as words (empty when it holds): rows 8px apart (gap and column gap
 * 8px), every chip a 36px pill (35.5 rounding; its radius half its height or more), rows' centres 44px or more apart, both probes on every row hitting their
 * own chip, wrapped onto two rows or more, wholly inside and no sideways overflow.
 */
export function coarseBroken(g) {
  const out = [];
  if (!g.coarse) out.push("the pointer is not coarse");
  if (g.rowGap !== 8) out.push(`row gap ${g.rowGap}, not 8`);
  if (g.colGap !== 8) out.push(`column gap ${g.colGap}, not 8`);
  if (g.rows.length < 2) out.push(`${g.rows.length} row(s): not wrapped`);
  for (const c of g.chips) {
    if (c.h < 35.5) out.push(`chip ${c.i} is ${c.h}px tall, under 36`);
    if (c.radius !== undefined && !(parseFloat(c.radius) >= c.h / 2)) out.push(`chip ${c.i}'s radius ${c.radius} is no pill`);
    if (c.up !== "self" || c.down !== "self") out.push(`chip ${c.i}: 21px above hits ${c.up}, below hits ${c.down}`);
    if (!c.whole) out.push(`chip ${c.i} is clipped`);
  }
  for (const [i, p] of g.pitch.entries()) if (p < 44) out.push(`rows ${i + 1}-${i + 2} pitch ${p}, under 44`);
  for (const [i, s] of g.gaps.entries()) if (Math.abs(s - 8) > 0.6) out.push(`rows ${i + 1}-${i + 2} stand ${s}px apart, not 8`);
  if (g.overflow > 0) out.push(`sideways overflow ${g.overflow}`);
  return out;
}

/** What the desktop contract says of a measure (a mouse): rows 6px apart, compact chips, wrapped. */
export function desktopBroken(g) {
  const out = [];
  if (g.coarse) out.push("the pointer is coarse");
  if (g.rowGap !== 6 || g.colGap !== 6) out.push(`gaps ${g.rowGap}/${g.colGap}, not 6/6`);
  if (g.rows.length < 2) out.push(`${g.rows.length} row(s): not wrapped`);
  for (const c of g.chips) if (c.h >= 28) out.push(`chip ${c.i} is ${c.h}px tall, not compact`);
  for (const [i, s] of g.gaps.entries()) if (Math.abs(s - 6) > 0.6) out.push(`rows ${i + 1}-${i + 2} stand ${s}px apart, not 6`);
  if (g.overflow > 0) out.push(`sideways overflow ${g.overflow}`);
  return out;
}
