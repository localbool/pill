// What the Pill Pal tests share: the app's board, an agent card opened on it, its bot once drawn,
// a reload that waits for the new document, and what the page said that a test should not hear.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Counts the WebGL contexts the page makes (any canvas): made, live now, and the most live at once.
// It can also take WebGL away.
export const COUNT = `(() => {
  const real = HTMLCanvasElement.prototype.getContext;
  window.__gl = { made: 0, live: 0, peak: 0 };
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    if (/webgl/i.test(String(kind))) {
      if (window.__noGL) return null;
      const c = real.call(this, kind, ...rest);
      if (c && !this.__counted) {
        this.__counted = true;
        const g = window.__gl;
        g.made++; g.live++; g.peak = Math.max(g.peak, g.live);
        this.addEventListener('webglcontextlost', () => g.live--, { once: true });
      }
      return c;
    }
    return real.call(this, kind, ...rest);
  };
})();`;

// Software WebGL (SwiftShader, as these tests draw) holds every live stage still unless a test asks to see it
// live: on a machine with no GPU each frame is the page's own CPU time.
export const LIVE = `window.__pillPalForceLive = true;`;

// The renderer the page's WebGL names (null: no WebGL2 at all), read as the stages read it (engine.js softwareGL):
// RENDERER, and behind Chrome's masked "WebKit WebGL" the unmasked name, from a context of its own that is given
// back at once. A browser that masks it (an anti-fingerprinting build that reports a made-up GPU) hides SwiftShader
// from the page, so the stages rightly go live there: the software-WebGL tests need a browser that names its own
// renderer, such as Chrome for Testing (from pill/client/app: CHROME="$(sh ../sync/bench/chrome.sh)").
export const RENDERER = `(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return null;
  let name = String(gl.getParameter(gl.RENDERER) || '');
  if (!name || /^webkit webgl$/i.test(name.trim())) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
  }
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
})()`;
// What the stages count as software (keep in step with engine.js SOFTWARE).
export const SOFTWARE_GL = /swiftshader|subzero|llvmpipe|lavapipe|softpipe|software|basic render|mesa offscreen/i;

export const board = async (app, project) => {
  await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board" } })`);
  await app.until(`document.querySelectorAll('.s10m a.ab-who').length > 3`, 20_000);
};
/** Opens the agent card on the n-th distinct handle (closing any open one first); its handle. */
export const card = async (app, n = 0) => {
  if (await app.run(`!!document.querySelector('.ab-card[data-open]')`)) {
    await app.run(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await app.until(`!document.querySelector('.ab-card[data-open]')`);
  }
  const pick = `(() => {
    const seen = new Map();
    for (const a of document.querySelectorAll('.s10m .ab-log a.ab-who')) {
      const r = a.getBoundingClientRect();
      if (r.top < 60 || r.bottom > innerHeight - 220 || !r.width) continue; // on screen, with room for the card
      if (!seen.has(a.textContent)) seen.set(a.textContent, a);
    }
    const a = [...seen.values()][${n} % seen.size];
    if (!a) return false;
    a.click();
    return true;
  })()`;
  for (let tries = 0; ; tries++) {
    await app.until(pick);
    const h = await app.until(`document.querySelector('.ab-card[data-open] .ab-chd')?.textContent || false`, 4000).catch(() => null);
    if (h) return h;
    if (tries >= 2) throw new Error("the agent card did not open");
  }
};
/** The open card's live stage, once its bot is drawn: box, canvas and how much of it the bot covers. */
export const drawn = (app) =>
  until3d(app, `(${INK.replace("SEL", "'.ab-card[data-open] .pps'")})`, 60_000);
/**
 * How a stage's canvas stands, or false until its first frame: its box, its device pixels, how much of it
 * is ink, and a checksum of the pixels (two different poses, two sums).
 */
export const INK = `(() => {
  const st = document.querySelector(SEL);
  const cv = st?.querySelector('canvas.pps-cv');
  if (!st || st.dataset.pal !== 'live' || !cv || !cv.width) return false;
  // read from a copy: the stage's own canvas is never read back (its 2D context stays on the GPU)
  const cp = document.createElement('canvas'); cp.width = cv.width; cp.height = cv.height;
  const g = cp.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, 0, 0);
  const px = g.getImageData(0, 0, cv.width, cv.height).data;
  let ink = 0, sum = 0;
  for (let i = 0; i < px.length; i += 4) { if (px[i + 3] > 24) ink++; sum = (sum * 31 + px[i] + 7 * px[i + 1] + 13 * px[i + 2] + px[i + 3]) >>> 0; }
  const r = st.getBoundingClientRect();
  return { w: r.width, h: r.height, right: r.right, nw: cv.width, label: st.getAttribute('aria-label'), cover: ink / (px.length / 4), sum };
})()`;
export const ink = (app, sel) => app.run(INK.replace("SEL", JSON.stringify(sel)));
/** A test stage of its own, fixed at (x, y) on the page; its selector. */
export async function mount(app, id, props, x = 200, y = 200) {
  await app.until(`typeof window.__pillStageMount === 'function'`, 20_000);
  await app.run(`(() => {
    const el = document.createElement('div');
    el.id = ${JSON.stringify(id)};
    el.style.cssText = 'position:fixed;left:${x}px;top:${y}px;z-index:99999';
    document.body.appendChild(el);
    (window.__stages ??= {})[${JSON.stringify(id)}] = window.__pillStageMount(el, ${JSON.stringify(props)});
    return true;
  })()`);
  return `#${id} .pps`;
}
export const setProps = (app, id, props) => app.run(`window.__stages[${JSON.stringify(id)}].set(${JSON.stringify(props)}), true`);
export const pose = (app, sel) => app.run(`(() => { const c = document.querySelector(${JSON.stringify(sel)} + ' canvas.pps-cv'); return c && window.__pillStage ? window.__pillStage.pose(c) : null; })()`);
/** Moves the mouse (CDP input: real pointer events), in a few steps. */
export async function mouse(app, type, x, y, extra = {}) {
  const press = type === "mousePressed";
  await app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !extra.buttons ? "none" : "left", buttons: press ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1, ...extra });
}
/** As until, and on a timeout says where the avatar stands (its state, the engine, the contexts, the console). */
export async function until3d(app, expr, ms) {
  try {
    return await app.until(expr, ms);
  } catch (e) {
    const now = await app.run(`(async () => { const av = document.querySelector('.ab-card[data-open] .ab-av'); const r = av?.getBoundingClientRect(); const raf = await Promise.race([new Promise((x) => requestAnimationFrame(() => x('raf ok'))), new Promise((x) => setTimeout(() => x('raf stalled'), 1500))]); return JSON.stringify({ rect: r && [r.left, r.top, r.width, r.height], vis: document.visibilityState, focus: document.hasFocus(), raf }); })()`).catch((x) => String(x));
    const where = now + "\n" + await app.run(`JSON.stringify({ pal: document.querySelector('.ab-card[data-open] .ab-av')?.dataset.pal ?? null, html: document.querySelector('.ab-card[data-open] .ab-av')?.outerHTML.slice(0, 400) ?? null, hook: typeof window.__pillPal, stats: window.__pillPal?.stats?.() ?? null, live: window.__pillStage?.stats?.() ?? null, gl: window.__gl ?? null, trace: window.__pillPalTrace ?? null, chunks: performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /snap-|three/.test(n)) })`).catch((x) => String(x));
    throw new Error(`${e.message.slice(0, 80)}\n${where}\n${JSON.stringify(app.said.slice(-25))}`);
  }
}
/** Reloads (or goes to `to`) and waits for the new document's app: the old one is marked, so it can't pass for the new. */
export async function reopen(app, to = null, extra = "true") {
  await app.run(`window.__stale = true; ${to ? `location.href = location.origin + ${JSON.stringify(to)}` : "location.reload()"}`);
  await app.until(`!window.__stale && typeof __pill !== 'undefined' && !!document.querySelector('.col') && (${extra})`, 30_000);
}
// Any error, and any warning but software WebGL's own note that reading pixels back stalls the GPU
// (SwiftShader says it whenever a WebGL canvas is copied out, which is how every stage draws).
export const BENIGN = /GPU stall due to ReadPixels/i;
export const troubles = (app) => app.said.filter((m) => (m.level === "error" || m.level === "warning" || m.level === "warn") && !BENIGN.test(m.text));
