// The wheel scrolls a screen wherever the pointer is on it: what scroll-dead-zones-browser.test.mjs (Chrome) and
// scroll-dead-zones-engines.mjs (Playwright's WebKit and Chromium) both walk. In the page, `__dz` finds a screen's pane,
// its one scroller and a grid of points over it; the caller sends the wheel at each and reads whether the pane moved.

const J = JSON.stringify;

/** The frames walked. Tablet and phone with a finger's page, and a wheel (an iPad's trackpad). */
export const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

/** The screens walked: `pane` what is swept, `column` where the page is made longer. */
export const SCREENS = ({ project, thread }) => [
  { name: "settings general", at: { project: null, screen: { kind: "settings-page", area: "general" } }, pane: ".main.us-main", column: ".u-body > .u-col" },
  { name: "settings models", at: { project: null, screen: { kind: "settings-page", area: "models" } }, pane: ".main.us-main", column: ".u-body > .u-col" },
  { name: "project settings", at: { project, screen: { kind: "settings" } }, pane: ".main.us-main", column: ".u-body > .u-col" },
  { name: "usage", at: { project: null, screen: { kind: "usage" } }, pane: ".main.uu-host", column: ".u-body > .u-col" },
  { name: "thread", at: { project, screen: { kind: "thread", id: thread } }, pane: ".app.r27 > .th", column: ".msgs" },
];

/** The setup guide, on a hub with nothing in it that offers it. */
export const GUIDE = { name: "setup guide", step: "harnesses", pane: ".ofl", column: ".ofl-pane .ofl-body" };
export const GUIDE_HUB = JSON.stringify({ PILL_HUB_FEATURES: "none,capsules,onboarding_flow" });

export const HELPERS = `(() => {
  const FEEDS = '.msgs, .main, .u-body, .ofl-pane, .ofl-main, .ab-logw, .trx';
  const d = (window.__dz = {});
  const live = (e) => e.clientHeight > 0 && e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY);
  d.pane = (q) => [...document.querySelectorAll(q)].find((e) => e.getBoundingClientRect().height > 100);
  // The page made longer than any window, in its own column, and its scroller put in the middle of it.
  d.ready = (q, column) => {
    const p = (d.p = d.pane(q));
    if (!p) return null;
    const c = p.querySelector(column);
    if (c && !c.querySelector(':scope > .dz-fill')) { const f = document.createElement('div'); f.className = 'dz-fill'; f.style.cssText = 'height:2400px;flex:none'; c.append(f); }
    d.all = [p, ...p.querySelectorAll(FEEDS)].filter((e) => e.matches(FEEDS) && live(e));
    return { scrollers: d.all.length, wide: p.scrollWidth - p.clientWidth };
  };
  d.points = (cols, rows) => {
    const r = d.p.getBoundingClientRect(), out = [];
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const x = Math.round(r.left + 8 + ((r.width - 30) * j) / (cols - 1)), y = Math.round(r.top + 14 + ((r.height - 28) * i) / (rows - 1));
      if (d.p.contains(document.elementFromPoint(x, y))) out.push({ x, y });
    }
    return out;
  };
  d.middle = () => { for (const e of d.all) e.scrollTop = 600; return d.still(); };
  d.placed = () => d.all.every((e) => Math.abs(e.scrollTop - 600) < 2);
  d.tops = () => d.all.map((e) => Math.round(e.scrollTop));
  d.still = () => new Promise((done) => { let last = '', same = 0, n = 0; (function look() { const now = d.tops().join(); same = now === last ? same + 1 : 0; last = now; if (same >= 5 || ++n > 200) return done(d.tops()); requestAnimationFrame(look); })(); });
  // Once something moved from \`was\`, at rest again; or where it all still is a second on (a busy page hears a wheel late).
  d.moved = (was) => new Promise((done) => { const end = performance.now() + 1000; (function look() { if (d.tops().join() !== was.join()) return d.still().then(done); if (performance.now() > end) return done(d.tops()); requestAnimationFrame(look); })(); });
  // What is at a point now, for a failure's message.
  d.name = (e) => e.tagName.toLowerCase() + '.' + String(e.className?.baseVal ?? e.className).trim().split(/\\s+/).slice(0, 2).join('.');
  d.hit = (x, y) => { const e = document.elementFromPoint(x, y); return e ? d.name(e) : null; };
  // The boxes between that and the pane's scroller that could take a wheel, and where they stand.
  // How much wider than its box what is in it really is, parts of a pixel and all (scrollWidth is whole pixels).
  d.part = (n) => { const r = document.createRange(); r.selectNodeContents(n); const c = getComputedStyle(n); return Math.round((r.getBoundingClientRect().width - (n.getBoundingClientRect().width - parseFloat(c.borderLeftWidth) - parseFloat(c.borderRightWidth) - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight))) * 1000) / 1000; };
  d.boxes = (x, y) => { const out = []; for (let n = document.elementFromPoint(x, y); n && n !== d.p && !d.all.includes(n); n = n.parentElement) { const c = getComputedStyle(n); if (/auto|scroll|hidden/.test(c.overflowX + c.overflowY)) out.push({ at: d.name(n), over: c.overflowX + '/' + c.overflowY + ' ' + c.overscrollBehaviorY, room: [n.scrollWidth - n.clientWidth, n.scrollHeight - n.clientHeight], part: d.part(n), now: [Math.round(n.scrollLeft), Math.round(n.scrollTop)] }); } return out; };
  // A point on what \`q\` finds on screen, half way down it or at its top edge: its middle, or nearer a side where something
  // else is over that. Where a wheel over it is sent; null where it is on top at none of them.
  d.at = (q, edge) => { const e = [...document.querySelectorAll(q)].find((n) => n.getClientRects().length); if (!e) return null; const r = e.getBoundingClientRect(), y = Math.round(edge ? r.top + 12 : r.top + r.height / 2); for (const part of [0.5, 0.1, 0.9]) { const x = Math.round(r.left + r.width * part), on = document.elementFromPoint(x, y); if (on && (e === on || e.contains(on))) return { x, y }; } return null; };
  // Where the scroller is on each frame, from now until it has been still for ten.
  d.film = () => { const f = (d.frames = []); let same = 0, n = 0; d.filmed = new Promise((done) => (function look() { const y = d.all[0].scrollTop; same = f.length && f.at(-1) === y ? same + 1 : 0; f.push(y); if ((same >= 10 && f[0] !== y) || ++n > 90) return done(f); requestAnimationFrame(look); })()); return true; };
  // At rest: nothing in the pane growing any more (the setup guide's rows come in after it is drawn).
  d.grown = () => new Promise((done) => { const end = performance.now() + 15000; let last = '', since = performance.now(); (function look() { const now = d.all.map((e) => e.scrollHeight).join(); if (now !== last) (last = now), (since = performance.now()); if (performance.now() - since > 1500 || performance.now() > end) return done(true); requestAnimationFrame(look); })(); });
  return true;
})()`;

/**
 * The pane's scroller put in its middle and still there after a rest longer than a sweep is remembered
 * (scrollPassThrough.ts ACTIVE_MS). A thread just opened holds its end, and lets go of it only for the reader's own
 * scroll up, so one is made; the setup guide grows as it loads. Where it stands then, or null: it never held.
 */
export async function place(io, up) {
  for (let i = 0; i < 12; i++) {
    await io.run("__dz.middle()");
    await new Promise((r) => setTimeout(r, 380));
    if (await io.run("__dz.placed()")) return io.run("__dz.tops()");
    if (up) await io.wheel(up.x, up.y, 0, -100);
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/**
 * Every point of the pane now on screen, down and then with a trackpad's sideways noise: the ones where nothing moved.
 * `io`: `run(expression)`, `wheel(x, y, dx, dy)`.
 */
export async function deadPoints(io, pane, column, { cols = 4, rows = 5 } = {}) {
  await io.run(HELPERS);
  const ready = await io.run(`__dz.ready(${J(pane)}, ${J(column)})`);
  if (!ready) return { error: `no pane ${pane}` };
  await io.run("__dz.grown()");
  const points = await io.run(`__dz.points(${cols}, ${rows})`);
  const dead = [];
  for (const [i, p] of points.entries()) {
    const before = await place(io, points[Math.floor(points.length / 2)]);
    if (!before) return { error: "its scroller never stayed in the middle", points: points.length, dead, ...ready };
    const hit = await io.run(`__dz.hit(${p.x}, ${p.y})`);
    const boxes = await io.run(`__dz.boxes(${p.x}, ${p.y})`);
    await io.wheel(p.x, p.y, i % 2 ? 30 : 0, 100);
    const after = await io.run(`__dz.moved(${J(before)})`);
    const moved = after.map((t, k) => t - before[k]).filter((v) => v !== 0);
    // Once, by the one scroller: a wheel never moves two, nor one twice as far.
    if (moved.length !== 1 || moved[0] < 40 || moved[0] > 160) dead.push({ ...p, hit, diagonal: i % 2 === 1, before, after, moved, boxes, then: await io.run(`__dz.boxes(${p.x}, ${p.y})`) });
  }
  return { points: points.length, dead, ...ready };
}
