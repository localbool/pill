// @p10node/office-engine adapter: the prebuilt module worker speaking `{ id, method, args }`. Reads use the calls Pill's
// Tier 1 uses (`xlsx.load`/`xlsx.block`, `docx.start` + `docx:blocks` events, `pptx.svg` drawn into the stage) and
// edits use `xlsx.set` / `docx.edit` / `pptx.setText` + `save`. Tier 1's guard (client/app/src/deliverables/office/
// workerGuard.ts) allows `xlsx.set` but NOT `docx.edit` or `pptx.setText` today: those round-trips measure what the
// engine can do once PO-1B allows them, not what Pill can reach now. The worker is called directly, without the guard.
export function p10node({ id, pkgDir, version }) {
  let worker = null, seq = 0, ext = null, blocks = [];
  const pending = new Map();
  const listeners = new Map();
  const call = (method, ...args) => new Promise((resolve, reject) => {
    const i = ++seq;
    const timer = setTimeout(() => { pending.delete(i); reject(new Error(`timeout ${method}`)); }, 120000);
    pending.set(i, { resolve, reject, timer });
    worker.postMessage({ id: i, method, args }, args[0] instanceof ArrayBuffer ? [args[0]] : []);
  });
  const on = (ev, fn) => listeners.set(ev, fn);
  const ref = (a1) => { const m = /^([A-Z]+)(\d+)$/.exec(a1); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { r: Number(m[2]) - 1, c: c - 1 }; };
  const texts = (o, out = [], depth = 0) => {
    if (depth > 12 || out.length > 4000) return out;
    if (typeof o === "string") out.push(o);
    else if (Array.isArray(o)) for (const x of o) texts(x, out, depth + 1);
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) if (k === "text" || k === "t" || k === "v" || k === "s" || typeof v === "object") texts(v, out, depth + 1);
    return out;
  };
  return {
    id, version, pkg: [pkgDir.replace("/node_modules/", "")], formats: ["xlsx", "docx", "pptx"],
    async init() {
      worker = new Worker(`${pkgDir}/dist/office-engine.worker.js`, { type: "module", name: id });
      worker.onmessage = (e) => {
        const m = e.data;
        if (m && m.event !== undefined) { listeners.get(m.event)?.(m.data); return; }
        const p = m && pending.get(m.id);
        if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        m.ok ? p.resolve(m.result) : p.reject(new Error(m.error || "engine failed"));
      };
      worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error(e.message || "worker error")); pending.clear(); };
    },
    async open(bytes, x) {
      if (!worker) await this.init();
      ext = x; blocks = [];
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      this.info = await call("open", buf, { name: `bench.${x}` });
    },
    async render(stage) {
      if (ext === "xlsx") {
        await call("xlsx.load", 0);
        const block = await call("xlsx.block", 0, 0, 59);
        const t = texts(block).join(" ");
        const pre = document.createElement("pre"); pre.textContent = t.slice(0, 5000); stage.append(pre);
        return { mode: "grid data (host-drawn, as Pill Tier 1)", text: t, rtl: !!(this.info?.xlsx && JSON.stringify(this.info.xlsx).includes('"rtl":true')) };
      }
      if (ext === "docx") {
        const done = new Promise((r) => on("docx:done", r));
        on("docx:blocks", (b) => blocks.push(b));
        await call("docx.start");
        await Promise.race([done, new Promise((r) => setTimeout(r, 60000))]);
        const t = texts(blocks).join(" ");
        const pre = document.createElement("pre"); pre.textContent = t.slice(0, 5000); stage.append(pre);
        return { mode: "blocks (host-drawn, as Pill Tier 1)", text: t, rtl: JSON.stringify(blocks).includes('"rtl":true') || JSON.stringify(blocks).includes('"bidi":true') };
      }
      const svg = await call("pptx.svg", 0);
      stage.innerHTML = svg;
      return { mode: "svg", text: stage.textContent };
    },
    async edit(spec) {
      if (spec.kind === "xlsx-cell") { const { r, c } = ref(spec.ref); return { result: summary(await call("xlsx.set", spec.sheet, [{ r, c, input: String(spec.value) }])) }; }
      if (spec.kind === "pptx-text") {
        const slide = await call("pptx.slide", spec.slide - 1);
        const el = slide.els.find((e) => (e.paras || e.text || e.txt)) || slide.els[0];
        const sid = el.id ?? el.sid;
        const model = await call("pptx.setText", spec.slide - 1, sid, [{ runs: [{ text: `Pill Office ${spec.text}` }] }]);
        return { result: { sid, keys: Object.keys(el), title: model.title } };
      }
      // docx: re-submit the first paragraph with the marker appended, as the editor does after typing.
      const first = blocks.flat(3).find((b) => b && typeof b === "object" && (b.pid !== undefined || b.id !== undefined));
      if (!first) throw new Error(`no paragraph block (blocks: ${JSON.stringify(blocks).slice(0, 400)})`);
      const pid = first.pid ?? first.id;
      const runs = (first.runs || first.parts?.[0] || []).map((r) => ({ ...r }));
      runs.push({ text: ` ${spec.text}` });
      const res = await call("docx.edit", { anchor: pid, list: [{ pid, from: pid, parts: [runs] }] });
      return { result: { pid, keys: Object.keys(first), changed: Object.keys(res.blocks || {}) } };
    },
    async save() { return new Uint8Array(await (await call("save")).arrayBuffer()); },
    async close() { worker?.terminate(); worker = null; for (const p of pending.values()) clearTimeout(p.timer); pending.clear(); },
    diag() { return { blocksSample: JSON.stringify(blocks.slice(0, 2)).slice(0, 1500) }; },
  };
}
function summary(r) { return r ? Object.keys(r) : r; }
