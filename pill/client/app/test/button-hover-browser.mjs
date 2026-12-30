// What the pointer does to a control's words, read in the running app: every button, link and list drawn on a page is held
// in `:hover` as the inspector does, and each word and icon in it is read against what is painted under it, at rest and
// hovered (the wash of design/hover-fill.css and any fade of a whole control counted in). Shared by
// button-hover-ui.test.mjs and button-hover-shots.mjs.

const J = JSON.stringify;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Blink's own pointer settings (CDP's emulated media does not reach a trackpad beside a finger): a mouse, an iPad with a trackpad, a finger alone. */
export const POINTER = {
  mouse: "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
  trackpad: "primaryPointerType=2,availablePointerTypes=6,primaryHoverType=1,availableHoverTypes=3",
  finger: "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
};
export const FRAMES = {
  desktop: { width: 1440, height: 900, pointer: "mouse" },
  tablet: { width: 834, height: 1194, pointer: "trackpad" },
  phone: { width: 390, height: 844, pointer: "finger" },
};

const PRESSED = "button, a[href], select, summary, [role=button], .chip";

/** Marks what can be pressed on the page, and says how many. */
const MARK = `(() => {
  document.getElementById('hv-still')?.remove();
  document.head.append(Object.assign(document.createElement('style'), { id: 'hv-still', textContent: '*,*::before,*::after{transition:none!important;animation:none!important}' }));
  for (const e of document.querySelectorAll('[data-hv]')) e.removeAttribute('data-hv');
  let n = 0;
  for (const e of document.querySelectorAll(${J(PRESSED)})) {
    const r = e.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    e.setAttribute('data-hv', n++);
  }
  return n;
})()`;

/** Each marked control: its fill as painted, and the least contrast of its words (4.5) and its icons (3). */
const READ = `(() => {
  const cv = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  const rgba = (s) => {
    if (seen.has(s)) return seen.get(s);
    let v; const m = /^color\\(srgb ([\\d.e-]+) ([\\d.e-]+) ([\\d.e-]+)(?: \\/ ([\\d.e-]+))?\\)$/.exec(s), n = /^rgba?\\(([\\d.]+), ([\\d.]+), ([\\d.]+)(?:, ([\\d.]+))?\\)$/.exec(s);
    if (m) v = [m[1] * 255, m[2] * 255, m[3] * 255, m[4] ?? 1].map(Number);
    else if (n) v = [n[1], n[2], n[3], n[4] ?? 1].map(Number);
    else { cv.clearRect(0, 0, 1, 1); cv.fillStyle = s; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; v = [d[0], d[1], d[2], d[3] / 255]; }
    seen.set(s, v); return v;
  };
  const over = (c, b) => [0, 1, 2].map((i) => b[i] + (c[i] - b[i]) * c[3]);
  const mix = (a, b, t) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t);
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const css = new Map();
  const of = (e) => { let c = css.get(e); if (!c) css.set(e, (c = getComputedStyle(e))); return c; };
  /** What is painted under \`e\` and the ink on it, each fade of a parent's counted: null where a picture is under it. */
  const paint = (e, ink) => {
    const path = []; for (let x = e; x; x = x.parentElement) path.unshift(x);
    const go = (i, back) => {
      const c = of(path[i]); let own = over(rgba(c.backgroundColor), back);
      if (c.backgroundImage !== 'none') {
        const stops = c.backgroundImage.match(/(?:rgba?|color)\\([^()]*\\)/g);
        if (!stops || !c.backgroundImage.startsWith('linear-gradient') || new Set(stops).size > 1) return null;
        own = over(rgba(stops[0]), own);
      }
      const inner = i === path.length - 1 ? { fill: own, ink: ink ? over(ink, own) : own } : go(i + 1, own);
      if (!inner) return null;
      const o = Number(c.opacity);
      return o < 1 ? { fill: mix(back, inner.fill, o), ink: mix(back, inner.ink, o) } : inner;
    };
    return go(0, [255, 255, 255]);
  };
  const out = [];
  for (const e of document.querySelectorAll('[data-hv]')) {
    const words = [], glyphs = [];
    const walk = document.createTreeWalker(e, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = walk.currentNode; n; n = walk.nextNode()) {
      if (n.nodeType === 3 ? !n.data.trim() : n.localName !== 'svg') continue;
      const host = n.nodeType === 3 ? n.parentElement : n;
      if (host.closest('.sr') || !host.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || (n !== e && n.parentElement?.closest('svg'))) continue;
      const c = of(host), p = paint(host, rgba(c.color));
      if (!p) continue;
      (n.nodeType === 3 ? words : glyphs).push({ s: n.nodeType === 3 ? n.data.trim().slice(0, 32) : 'icon', c: ratio(p.ink, p.fill), big: parseFloat(c.fontSize) >= 24 });
    }
    const own = paint(e, null);
    out.push({ id: e.dataset.hv, cls: e.localName + '.' + [...e.classList].slice(0, 4).join('.'), off: e.matches(':disabled,[aria-disabled=true]'), at: e.parentElement?.className?.toString().slice(0, 40) ?? '', words, glyphs, fill: own?.fill ?? null, opacity: Number(of(e).opacity), step: null });
  }
  return out;
})()`;

/** Every marked control held in \`:hover\` at once, or let go. */
async function hold(app, on) {
  const { root } = await app.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await app.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-hv]" });
  await Promise.all(nodeIds.map((nodeId) => app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: on ? ["hover"] : [] }).catch((e) => {
    if (!/Could not find node/.test(e.message)) throw e; // drawn again since it was found: `hovered` reads the page over
  })));
}

const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/**
 * The page as it stands, in each of `looks` (`{ name, css }`, a palette's sheet or none): each control at rest and hovered.
 * `lost`: a word that reads at rest (4.5:1; 3:1 large, or an icon) and does not under the pointer. `least`: the lowest of
 * those that read at rest. `still`: a filled `.u-btn`, `.btn` or `.chip` whose fill does not move; `lit`: those whose does.
 */
export async function hovered(app, looks = [{ name: "", css: "" }]) {
  await app.send("DOM.enable");
  await app.send("CSS.enable");
  const all = [];
  for (const look of looks) {
    await app.run(`(() => { document.getElementById('hv-look')?.remove(); const h = document.documentElement; if (${J(look.css)}) { h.dataset.uLook = 'hv'; document.head.append(Object.assign(document.createElement('style'), { id: 'hv-look', textContent: ${J(look.css)} })); } else delete h.dataset.uLook; return true; })()`);
    // A page still filling in draws a control again as it is read, and its mark goes with the old one: read it over, so
    // that none is passed by.
    let count, rest, over;
    for (let tries = 1; ; tries++) {
      count = await app.run(MARK);
      rest = await app.run(READ);
      await hold(app, true);
      over = new Map((await app.run(READ)).map((x) => [x.id, x]));
      await hold(app, false);
      const gone = rest.filter((a) => !over.has(a.id));
      if (!gone.length) break;
      if (tries === 6) throw new Error(`${gone.length} of ${count} controls were drawn again at every read: ${gone.slice(0, 5).map((a) => a.cls).join(", ")}`);
      await wait(400);
    }
    const lost = [], still = [], moved = [];
    let least = { c: 99 }, words = 0;
    for (const a of rest) {
      const b = over.get(a.id);
      if (!b || a.off) continue;
      for (const [kind, floor] of [["words", 4.5], ["glyphs", 3]]) a[kind].forEach((w, i) => {
        const h = b[kind][i], need = w.big ? 3 : floor;
        if (!h || w.c < need) return;
        words++;
        if (h.c < need) lost.push({ look: look.name, cls: a.cls, at: a.at, word: w.s, rest: +w.c.toFixed(2), hover: +h.c.toFixed(2) });
        if (kind === "words" && h.c < least.c) least = { c: +h.c.toFixed(2), rest: +w.c.toFixed(2), cls: a.cls, word: w.s };
      });
      const step = a.fill && b.fill ? ratio(a.fill, b.fill) : null;
      if (/\.(u-btn|btn|chip)(?![\w-])/.test(a.cls) && step !== null) (step < 1.03 && b.opacity === a.opacity ? still : moved).push({ look: look.name, cls: a.cls, at: a.at, step: +step.toFixed(3), word: a.words[0]?.s ?? "" });
    }
    all.push({ look: look.name, count, words, lost, still, moved: moved.length, lit: [...new Set(moved.map((m) => m.cls))], faded: rest.filter((a) => !a.off && (over.get(a.id)?.opacity ?? 1) < a.opacity - 0.01).map((a) => a.cls), least });
  }
  return all;
}

/** The pages looked at: every root screen, a project's, a discussion's with its composer, and each Settings page. */
export const pages = ({ project, thread, vm, count }) => [
  { name: "home", hash: "" },
  { name: "inbox", hash: "#/inbox" },
  { name: "assistant", hash: "#/assistant" },
  { name: "views", hash: "#/views" },
  { name: "files", hash: "#/files" },
  { name: "usage", hash: "#/usage" },
  ...(project ? ["", "/roles", "/wiki", "/board", "/outcomes", "/deliverables", "/settings"].map((x) => ({ name: `project${x.replace("/", "-")}`, hash: `#/p/${project}${x}` })) : []),
  ...(thread ? [{ name: "discussion", go: thread }] : []),
  ...(vm ? [{ name: "vm-chip", go: vm, ready: `!!document.querySelector('.comp .u-mp-place-v')` }] : []),
  ...(count ? [{ name: "count-chip", go: count, ready: `!!document.querySelector('.comp .u-mp-place-b')` }] : []),
  ...["general", "appearance", "appearance/builder", "models", "models/claude-code", "places", "places/sandboxes", "integrations", "channels", "notifications", "devices", "vault", "updates", "mcp", "usage", "projects", "memory"].map((x) => ({ name: `settings-${x.replace(/\W/g, "-")}`, hash: `#/settings/${x}` })),
];

export async function open(app, frame, mode, page) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: frame.width, height: frame.height, deviceScaleFactor: 0, mobile: frame.width <= 600 });
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${page.hash ?? ""}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.bd .app')`, 30_000);
  if (page.go) {
    await app.run(`(__pill.go({ project: ${J(page.go.project ?? null)}, screen: { kind: "thread", id: ${J(page.go.id)} } }), true)`);
    await app.until(`!!document.querySelector('.comp-r')`, 20_000);
  }
  if (page.ready) await app.until(page.ready, 20_000);
  await app.run(`document.fonts.ready.then(() => true)`);
  await wait(page.settle ?? 500);
}
