// Page side of the bench: loads one engine adapter (?engine=<id>) and exposes `window.bench`, whose steps the runner
// calls with page.evaluate. Every step answers { ok, ms, ...} or { ok: false, error } and never throws, so one engine
// failing a step does not hide the rest of its results.
const id = new URLSearchParams(location.search).get("engine");
const stage = document.getElementById("stage");
const t = () => performance.now();
const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
const b64 = {
  enc(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
  dec(s) { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; },
};
const errText = (e) => String(e && (e.stack || e.message) || e).slice(0, 1200);
async function step(fn) {
  const t0 = t();
  try { const r = (await fn()) || {}; return { ok: true, ms: +(t() - t0).toFixed(1), ...r }; }
  catch (e) { return { ok: false, ms: +(t() - t0).toFixed(1), error: errText(e) }; }
}

let adapter = null;
const ARABIC = /[؀-ۿ]/;

window.bench = {
  ready: false,
  async init() {
    return step(async () => {
      const mod = await import(`/engines/${id}.mjs`);
      adapter = mod.default;
      const tImp = t();
      await adapter.init();
      return { info: { id: adapter.id, formats: adapter.formats, initMs: +(t() - tImp).toFixed(1) } };
    });
  },
  /** fetch + open + render + paint of a corpus file (url) or of bytes (b64) */
  async open(src, ext) {
    return step(async () => {
      const t0 = t();
      const bytes = src.url ? new Uint8Array(await (await fetch(src.url)).arrayBuffer()) : b64.dec(src.b64);
      const t1 = t();
      stage.replaceChildren();
      await adapter.open(bytes, ext, stage);
      const t2 = t();
      const view = (await adapter.render(stage)) || {};
      const t3 = t();
      await paint();
      const t4 = t();
      return { fetchMs: +(t1 - t0).toFixed(1), openMs: +(t2 - t1).toFixed(1), renderMs: +(t3 - t2).toFixed(1), firstPaintMs: +(t4 - t1).toFixed(1), view: summarize(view) };
    });
  },
  async edit(spec) { return step(() => adapter.edit(spec)); },
  async save() {
    return step(async () => {
      const out = await adapter.save();
      const u8 = out instanceof Uint8Array ? out : new Uint8Array(out instanceof Blob ? await out.arrayBuffer() : out);
      return { bytes: u8.length, b64: b64.enc(u8) };
    });
  },
  async close() { return step(async () => { await adapter.close(); stage.replaceChildren(); }); },
  probe() {
    return {
      crossOriginIsolated: self.crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
      jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      ua: navigator.userAgent,
    };
  },
};

/** What was drawn: DOM text sample, Arabic presence and RTL direction in the stage, plus the adapter's own notes. */
function summarize(view) {
  const text = (view.text ?? stage.innerText ?? "").slice(0, 20000);
  let rtlDom = false;
  for (const el of stage.querySelectorAll("*")) {
    if (el.getAttribute("dir") === "rtl" || el.getAttribute("direction") === "rtl" || (el.style && el.style.direction === "rtl")) { rtlDom = true; break; }
  }
  if (!rtlDom) for (const el of Array.from(stage.querySelectorAll("*")).slice(0, 4000)) if (getComputedStyle(el).direction === "rtl") { rtlDom = true; break; }
  return {
    mode: view.mode || "unknown",
    nodes: stage.querySelectorAll("*").length,
    canvases: stage.querySelectorAll("canvas").length,
    textChars: text.length,
    arabicText: ARABIC.test(text) || ARABIC.test(stage.innerHTML.slice(0, 2_000_000)),
    rtlDom: rtlDom || !!view.rtl,
    sample: text.replace(/\s+/g, " ").slice(0, 160),
    note: view.note,
  };
}
window.bench.ready = true;
