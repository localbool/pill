// Pictures of an archive open in the running app (demo/run.mjs: a real hub, a stand-in node, the built app), for looking
// at by eye (the 4-layer UI gate's layer 3), and the measures a picture can't be trusted to show: a finger's targets,
// what stands past an edge, the archive's name and its Download drawn once, a size on a chosen row still readable. On a
// desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light:
//
//   ask, ask-image, ask-pdf, ask-code, ask-filter   a kit an ask pins: its list, its files, its filter
//   notice                                          the same kit as a .tar.gz, brought by a notice
//   expanded, expanded-file, expanded-doc           Expanded (a phone's Full screen), its list and a file of it
//   panel, thread, compare, notes                   beside its thread, on its cards, against its first revision, with Notes
//   expanded-code, hidden, rows, ask-notes, ask-site  a code file's well, macOS's own files shown, rows pointed at and under
//                                                   the keys, Notes in an ask, an ask with 1,204 files
//   streaming, entry-over, encrypted, nested, none, no-match, one, few, many, empty, large, corrupt   what it may say instead
//
//   CHROME=… node test/deliverables-archive-shots.mjs <folder>   (ARCHIVE_ONLY=ask,notice ARCHIVE_DEVICES=phone: only these)
//
// Writes <view>-<device>-<mode>.png and manifest.json (with `checks`). Exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedArchives } from "./deliverables-archive-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-archive-shots");
mkdirSync(out, { recursive: true });
const asked = (name) => (process.env[name] ?? "").split(",").filter(Boolean);
const wants = (name, v) => !asked(name).length || asked(name).includes(v);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
].filter((d) => wants("ARCHIVE_DEVICES", d.name));
const manifest = [];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 800) });
  if (!ok) console.log(`CHECK FAIL ${name}: ${String(detail).slice(0, 800)}`);
};

process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "deliverable_archive_browser" });
const app = await openApp({ width: 1440, height: 900, quiet: true, scale: 1, hover: true });
await app.listen();
try {
  const w = await seedArchives(app.hub, { log: (l) => console.log(`seed: ${l}`) });
  const D = "section.dlv:not([data-placement=inline])";
  const go = (screen) => app.run(`__pill.go({ project: ${J(w.project)}, screen: ${J(screen)} })`);
  const until = (expr, ms = 25_000) => app.until(expr, ms).then(() => true, () => false);
  const there = (sel) => `!!document.querySelector(${J(sel)})`;
  const press = (name) => app.run(`(() => { const r = [...document.querySelectorAll(${J(`${D} .dlva-row`)})].find((x) => x.querySelector(".dlva-name").textContent === ${J(name)}); r?.click(); return !!r; })()`);
  /** What a picture can't be trusted to show, measured. */
  const measure = () =>
    app.run(`(() => {
      const s = document.querySelector(${J(D)}), a = s?.querySelector(".dlva");
      if (!a) return null;
      const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
      const all = (q, from = a) => [...from.querySelectorAll(q)].filter(seen);
      const box = a.getBoundingClientRect();
      const past = [...all(".dlva-head>*"), ...all(".dlva-row"), ...all(".dlva-facts"), ...all(".dlva-card")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1); }).map((e) => e.className);
      const small = all(".dlva button, .dlva-row, .dlva input").filter((e) => e.getBoundingClientRect().height < 44 && !e.closest(".dlva-body .dla, .dlva-body .dlv-office") && !e.matches(".dlv-clear")).map((e) => e.className + " " + Math.round(e.getBoundingClientRect().height));
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgb = (c, on) => { canvas.fillStyle = on ? "rgb(" + on.join(",") + ")" : "#000"; canvas.fillRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const ground = (e) => { const way = []; for (let n = e; n; n = n.parentElement) way.unshift(getComputedStyle(n).backgroundColor); return way.reduce((on, c) => rgb(c, on), [0, 0, 0]); };
      const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const contrast = (e) => { const on = ground(e), [x, y] = [lum(on), lum(rgb(getComputedStyle(e).color, on))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const faint = all(".dlva-size, .dlva-name, .dlva-in, .dlva-path, .dlva-facts bdi, .dlva-hidden, .dlv-fallback-meta bdi").filter((e) => contrast(e) < 4.5).map((e) => e.className + " " + contrast(e).toFixed(2));
      const lined = all(".dlva, .dlva-list, .dlva-preview, .dlva-head, .dlva-row, .dlva-field input, .dlva-contents, .dlva-dl, .dlva-card").filter((e) => { const c = getComputedStyle(e); return (c.borderTopWidth !== "0px" && c.borderTopColor !== "rgba(0, 0, 0, 0)") || c.boxShadow !== "none"; }).map((e) => e.className);
      const code = all(".dlva-body .dla-code-host")[0], lines = code?.querySelector("diffs-container")?.shadowRoot?.querySelector("pre");
      const wells = code ? [a.querySelector(".dlva-body"), code, lines].map((e) => (e ? getComputedStyle(e).backgroundColor : "none")) : [];
      const held = a.getAnimations({ subtree: true }).filter((x) => x.playState === "finished" && x.effect.target.matches(".dlva-list, .dlva-preview")).map((x) => x.animationName);
      return { held, wells, layout: a.dataset.layout, covered: a.hasAttribute("data-covered"), title: a.querySelector(".dlva-title")?.textContent ?? "", facts: a.querySelector(".dlva-facts")?.innerText ?? "", list: Math.round(a.querySelector(".dlva-list")?.getBoundingClientRect().width ?? 0), width: Math.round(box.width), rows: all(".dlva-row").filter((r) => { const b = r.getBoundingClientRect(), p = r.closest(".dlva-rows").getBoundingClientRect(); return b.bottom <= p.bottom + 1 && b.top >= p.top - 1; }).length, past, small, faint, lined,
        downloads: all(".dlva-preview button").filter((b) => /Download/.test(b.getAttribute("aria-label") ?? b.textContent)).length, bar: s.querySelector(".dlv-bar")?.innerText.replace(/\\s+/g, " ") ?? "", sideways: document.documentElement.scrollWidth > innerWidth };
    })()`);
  const shoot = async (view, device, mode) => {
    if (!device.touch && view !== "rows") await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: device.width - 4, y: device.height - 4 });
    await app.run("document.fonts.ready.then(() => true)");
    await sleep(450);
    const m = await measure();
    const at = `${view}/${device.name}/${mode}`;
    if (m && view !== "compare") {
      check(`${at}: nothing past an edge`, !m.past.length && !m.sideways, J(m));
      check(`${at}: no line, ring or shadow`, !m.lined.length, J(m.lined));
      check(`${at}: every word at 4.5:1 or more`, !m.faint.length, J(m.faint));
      check(`${at}: one Download in the open file at most`, m.downloads <= 1, J(m));
      check(`${at}: the bar never says Read-only`, !/Read-only/.test(m.bar), m.bar);
      check(`${at}: nothing that moved keeps a layer of its own`, !m.held.length, J(m.held));
      if (m.wells.length) check(`${at}: code is on the well's tone, to its foot`, new Set(m.wells).size === 1, J(m.wells));
      else if (/code$/.test(view)) check(`${at}: code is open`, false, J(m));
      if (device.touch) check(`${at}: a finger's targets`, !m.small.length, J(m.small));
    }
    const file = `${view}-${device.name}-${mode}.png`;
    await app.shot(join(out, file));
    manifest.push({ file, view, device: device.name, mode, facts: m });
    console.log(`SHOT ${file} ${m ? J({ layout: m.layout, title: m.title, rows: m.rows, list: m.list, width: m.width }) : ""}`);
    return m;
  };
  const file = (key) => async () => (await go({ kind: "deliverable", id: w.files[key].id }), until(there(`${D} :is(.dlva-row,.dlv-fallback,.dlva-title)`)));
  const ask = async () => (await go({ kind: "needs", ask: w.ask }), await until(there(".akp-file .dlva-row")), app.run(`(document.querySelector(".akp-file").scrollIntoView({ block: "center" }), true)`));
  const opens = (from, name, ready) => async () => (await from(), await press(name), until(there(`${D} .dlva-body ${ready}`)), sleep(700));
  const filter = (q) => app.run(`(() => { const f = document.querySelector(${J(`${D} .dlva-lhead input`)}); f.value = ${J(q)}; f.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  const VIEWS = {
    ask: async () => (await ask(), until(`!document.querySelector(${J(`${D} .dlva[data-layout=split]`)}) || !!document.querySelector(${J(`${D} .dlva-body .dla-md`)})`)),
    "ask-image": opens(ask, "hero.png", "img"),
    "ask-pdf": opens(ask, "brief.pdf", "canvas"),
    "ask-code": opens(ask, "plans.ts", ".dla-code-host"),
    "ask-filter": async () => (await ask(), filter("site p")),
    notice: async () => (await go({ kind: "needs", notice: w.notice }), await until(there(".akp-file .dlva-row")), app.run(`(document.querySelector(".akp-file").scrollIntoView({ block: "center" }), true)`)),
    expanded: file("kit"),
    "expanded-file": opens(file("kit"), "hero.png", "img"),
    "expanded-doc": opens(file("kit"), "launch-plan.docx", ".dlv-office .dlv-para, .dlva-body .dlv-office"),
    encrypted: opens(file("kit"), "signed-terms.pdf", ".dlva-card"),
    nested: opens(file("kit"), "old-assets.zip", ".dlva-card"),
    none: opens(file("kit"), "firmware.bin", ".dlva-card"),
    "no-match": async () => (await file("kit")(), filter("invoice")),
    one: file("one"),
    few: file("few"),
    many: file("many"),
    "expanded-code": opens(file("kit"), "plans.ts", ".dla-code-host"),
    hidden: async () => (await file("kit")(), await sleep(400), app.run(`(document.querySelector(${J(`${D} .dlva-hidden`)}).click(), true)`)),
    "entry-over": opens(file("over"), "film.mp4", ".dlva-card"),
    "ask-notes": async () => (await VIEWS.ask(), await sleep(400), await app.run(`(document.querySelector(".akp-file .dlv-notes-btn").click(), true)`), sleep(600)),
    "ask-site": async () => (await go({ kind: "needs", ask: w.siteAsk }), await until(there(".akp-file .dlva-row")), app.run(`(document.querySelector(".akp-file").scrollIntoView({ block: "center" }), true)`)),
    // The keys on one row and the pointer on another, beside the one chosen (a mouse's alone).
    rows: async (device) => {
      if (device.touch) return false;
      await file("kit")();
      await until(there(`${D} .dlva-body .dla-md`));
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
      const at = await app.run(`(() => { const r = [...document.querySelectorAll(${J(`${D} .dlva-row`)})], by = (n) => r.find((x) => x.querySelector(".dlva-name").textContent === n); by("docs").focus(); const b = by("plans.ts").getBoundingClientRect(); return { x: b.left + 90, y: b.top + b.height / 2 }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      await sleep(300);
      // Each a step on from the one before, wide enough to see: names of colours that only differ are not told apart.
      const steps = await app.run(`(() => {
        const r = [...document.querySelectorAll(${J(`${D} .dlva-row`)})], g = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const lum = (...on) => { for (const c of on) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); } const [x, y, z] = [...g.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * x + 0.7152 * y + 0.0722 * z; };
        const list = getComputedStyle(document.querySelector(${J(`${D} .dlva-list`)})).backgroundColor, tone = (n) => lum(list, getComputedStyle(r.find((x) => x.querySelector(".dlva-name").textContent === n)).backgroundColor);
        const at = ["brand", "plans.ts", "README.md", "docs"].map(tone);
        return at.slice(1).map((v, i) => +((Math.max(v, at[i]) + 0.05) / (Math.min(v, at[i]) + 0.05) * (Math.sign(v - at[i]) === Math.sign(at[3] - at[0]) ? 1 : -1)).toFixed(3));
      })()`);
      check("rows: at rest, pointed at, chosen and where the keys are, each a step on", steps.every((s) => s >= 1.05), J(steps));
    },
    // A tar as it comes: most of it still to come.
    streaming: async () => {
      await app.run(`(() => { const real = (window.__fetch ??= window.fetch); window.fetch = async (u, i) => { const r = await real(u, i); if (i?.headers?.Range || !/files\\/stream/.test(String(u)) || !r.body) return r; const from = r.body.getReader(); let n = 0; return new Response(new ReadableStream({ async pull(c) { if (n > 1300000) return new Promise(() => {}); const { done, value } = await from.read(); if (done) return c.close(); n += value.byteLength; c.enqueue(value); } }), { status: r.status, headers: r.headers }); }; return true; })()`);
      await go({ kind: "deliverable", id: w.files.tgz.id });
      const ok = await until(there(`${D} .u-stream`));
      await app.run("((window.fetch = window.__fetch), true)");
      return ok;
    },
    empty: file("empty"),
    large: file("large"),
    corrupt: file("corrupt"),
    compare: async () => (await go({ kind: "deliverable", id: w.files.kit.id, view: "compare" }), until(`document.querySelectorAll(${J(`${D} .dlva-row`)}).length > 0`)),
    notes: async () => (await file("kit")(), await sleep(400), app.run(`(document.querySelector(${J(`${D} .dlv-notes-btn`)})?.click(), true)`)),
    thread: async () => {
      await go({ kind: "thread", id: w.thread });
      const card = `.dlc[data-deliverable="${w.files.kit.id}"]`;
      await until(there(card));
      await sleep(1500);
      await app.run(`(document.querySelector(${J(card)}).scrollIntoView({ block: "center" }), true)`);
      return until(there(`${card} .dlva-crop-names li`));
    },
    panel: async (device) => {
      // A tablet upright has no room beside its thread: the card opens Expanded there.
      if (device.width < 1000) return false;
      await VIEWS.thread();
      await app.run(`(document.querySelector('.dlc[data-deliverable="${w.files.kit.id}"] .dlc-crop').click(), true)`);
      return until(there(`section.dlv[data-placement=panel] .dlva-row`));
    },
  };
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of ["dark", "light"]) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
      await go({ kind: "none" });
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      for (const [view, show] of Object.entries(VIEWS)) {
        if (!wants("ARCHIVE_ONLY", view)) continue;
        try {
          // The file left open is let go of first, so each view opens as a person first meets it.
          await go({ kind: "none" });
          await until(`!${there(D)}`, 5_000);
          await sleep(1200);
          if ((await show(device)) === false) {
            if (view === "panel" ? device.width >= 1000 : view !== "rows") check(`${view}/${device.name}/${mode}: opened`, false);
            else continue;
          }
          const m = await shoot(view, device, mode);
          if (view === "ask" && device.name === "desktop") check(`${view}/${mode}: split, the list at 238 of 744`, m?.layout === "split" && m.width === 736 ? m.list >= 230 && m.list <= 240 : m?.layout === "split", J(m));
          if (view === "ask-site") {
            const size = await app.run(`(() => { const s = document.querySelector(${J(`${D} .dlva-facts>span`)}); return { cut: s.scrollWidth > s.clientWidth, words: s.innerText }; })()`);
            check(`${view}/${device.name}/${mode}: its size is not cut`, !size.cut && /MB$/.test(size.words), J(size));
          }
          if (view === "ask" && device.mobile) check(`${view}/phone/${mode}: the list, six rows or more`, m?.layout === "one" && !m.covered && m.rows >= 6, J(m));
        } catch (e) {
          check(`${view}/${device.name}/${mode}: ran`, false, String(e?.stack ?? e));
        }
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error" && !/Failed to load resource/.test(s.text));
  check("the page threw nothing", errors.length === 0, J(errors.slice(0, 4)));
} finally {
  writeFileSync(join(out, "manifest.json"), J({ manifest, checks }, null, 2));
  await app.close();
}
const failed = checks.filter((c) => !c.ok);
console.log(`${manifest.length} pictures, ${checks.length - failed.length}/${checks.length} checks ok`);
process.exit(failed.length ? 1 : 0);
