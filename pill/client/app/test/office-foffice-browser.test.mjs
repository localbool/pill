// PO-2C Pages in a browser: the real app on a demo hub (demo/run.mjs: a real hub, a stand-in node, the built app), in
// Playwright's Chromium and WebKit, at 1440 x 900 (and 390 x 844 with a finger). Boot, a workbook, a deck and a
// document in Edit fetch nothing of Pages; Pages paints from this origin only, with no COOP/COEP; an edit staged in
// Edit shows in Pages, Undo and Redo redraw it, and going back keeps it; Arabic paints right to left; a document in
// families with no twin of their own (Calibri Light, Tahoma right to left, Segoe UI, Consolas) leaves no text undrawn;
// 5 x open/close and 5 x revision switches end every worker they start and keep the browser's memory bounded; both
// sides of Compare in Pages run two workers and leave none; a worker that stops shows a calm notice that never touches
// the staged edits. A document in Calibri fetches Celeborn CF (its twin with Calibri's metrics), with its bold; today's
// Word defaults (Aptos, bold Aptos and Aptos Display) fetch their own twins (Intos CF, Intos Display CF), and a
// document that only names Calibri (behind its paragraph marks) the small Carlito: each once and only for the document
// that asks. One worker laying out a Times New Roman document and then, after Undo, the same with Calibri text fetches
// Celeborn CF for the second (no face kept from the first stands in) and nothing twice. The browser-free half is
// office-foffice.test.mjs.
//
// Needs `PLAYWRIGHT_DIR` (a folder with `node_modules/playwright`, its Chromium and WebKit installed), `dist/` built,
// and the hub and stand-in node in `pill/target/release`; skipped otherwise. `FOFFICE_OUT=<dir>` keeps the pictures,
// lossless 100% crops (`crops/`) and the numbers (`foffice-report.json`). `FOFFICE_ENGINES=chromium` runs one engine.
// Every engine not run (no browser, or left out of `FOFFICE_ENGINES`) is a skipped test in the counts, with its reason.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipEntries, zipOf } from "./zip.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const OFFICE = resolve(APP, "src/deliverables/office");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The tool row's rule before Outline, and the Outline button, in the deliverable `main` names (Edit, a doc with headings). */
const OUTLINE_SEP = (main) => `${main} .dlv-office-tools .dlv-office-outline-sep`;
const OUTLINE_TOGGLE = (main) => `${main} .dlv-office-tools .dlv-office-outline-toggle`;

// ------------------------------------------------------------------------------------------------- a .docx by hand

/** The engine's blank document with paragraphs whose runs name their families (`rtl`: the complex-script family). */
function familiesDocx(blank, paragraphs) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = paragraphs
    .map(({ font, text, rtl, size, bold }) => {
      const fonts = rtl ? `<w:rFonts w:cs="${font}"/><w:rtl/>` : `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`;
      const sz = size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : "";
      return `<w:p><w:pPr>${rtl ? "<w:bidi/>" : ""}</w:pPr><w:r><w:rPr>${fonts}${bold ? "<w:b/>" : ""}${sz}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
    })
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zipOf(zipEntries(blank).map((e) => (e.name === "word/document.xml" ? { name: e.name, data: Buffer.from(xml, "utf8") } : e)));
}

/**
 * Times New Roman text (Calibri behind the marks, the blank's default) and a Calibri paragraph (block 1), which an edit
 * empties: Pages then lays out a document with no Calibri text, and after Undo the same worker one with it.
 */
const TNR_THEN_CALIBRI = [
  { font: "Times New Roman", text: "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan." },
  { font: "Calibri", text: "Signed for the finance team, in Calibri." },
];

/** The families fixture: none of them has a twin of its own in the pack (F-Office 0.9.1 has none for them). */
const FAMILIES = [
  { font: "Calibri Light", text: "A heading in Calibri Light, Word's heading font", size: 32 },
  { font: "Tahoma", text: "نمت الإيرادات بنسبة ١٨ خلال الربع، بقيادة منطقة الخليج.", rtl: true },
  { font: "Segoe UI", text: "A paragraph in Segoe UI." },
  { font: "Consolas", text: "const pages = await client.open(bytes); // Consolas" },
];

/** Today's Word defaults: a heading in Aptos Display, body in Aptos and bold Aptos, each with a twin of its own. */
const MODERN = [
  { font: "Aptos Display", text: "Quarterly report to the board", size: 40 },
  { font: "Aptos", text: "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan everywhere but the Levant." },
  { font: "Aptos", text: "We ask the board to approve the Maghreb line.", bold: true },
  { font: "Aptos", text: "The detail is in the attached workbook; thank you for your time." },
];

// ------------------------------------------------------------------------------------------------- in a browser

const PILL = resolve(APP, "../..");
const HUB_BIN = resolve(PILL, "target/release/pill-hub");
const PW_DIR = process.env.PLAYWRIGHT_DIR;
const ENGINES = (process.env.FOFFICE_ENGINES ?? "chromium,webkit").split(",").map((s) => s.trim()).filter(Boolean);
const OUT = process.env.FOFFICE_OUT ? resolve(process.env.FOFFICE_OUT) : null;
const BROWSER_SKIP = !PW_DIR ? "PLAYWRIGHT_DIR is not set" : !existsSync(HUB_BIN) ? "no hub in pill/target/release" : !existsSync(resolve(APP, "dist/index.html")) ? "no dist/ (npm run build)" : false;
/**
 * Most the browser's memory may grow over 5 rounds. Chromium collects garbage and purges its caches when asked
 * (`HeapProfiler.collectGarbage`, a critical `Memory.simulatePressureNotification`) before each reading, so its bound
 * is under what PO-0's main-thread harness grew (+25.7 MB). WebKit cannot be asked, and its allocator keeps freed
 * pages, so its PSS moves by tens of MB either way on the same code (-46 to +55 over runs): there it bounds only a
 * gross leak, beside what does not depend on a collector (every worker ended, every canvas zeroed, every observer
 * disconnected) and its virtual size, which holds each WebAssembly memory's reservation while its worker lives.
 */
const GROWTH_MB = { chromium: Number(process.env.FOFFICE_GROWTH_MB ?? 16), webkit: Number(process.env.FOFFICE_WEBKIT_GROWTH_MB ?? 96) };
const report = { engines: {} };

/** PSS of a process and its children, Linux only (RSS where PSS is not readable), in MB. */
function treeMB(root) {
  const kids = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(Number(d));
    } catch {}
  }
  let kb = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    try {
      kb += Number(readFileSync(`/proc/${p}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+) kB/m)?.[1] ?? 0);
    } catch {
      try {
        kb += Number(readFileSync(`/proc/${p}/status`, "utf8").match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? 0);
      } catch {}
    }
    for (const c of kids.get(p) ?? []) stack.push(c);
  }
  return +(kb / 1024).toFixed(1);
}

/** Virtual size of a process and its children, in GB: each live WebAssembly memory holds a large reservation. */
function treeVmGB(root) {
  const kids = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(Number(d));
    } catch {}
  }
  let kb = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    try {
      kb += Number(readFileSync(`/proc/${p}/status`, "utf8").match(/^VmSize:\s+(\d+) kB/m)?.[1] ?? 0);
    } catch {}
    for (const c of kids.get(p) ?? []) stack.push(c);
  }
  return +(kb / 1024 / 1024).toFixed(2);
}

async function seedDocs(hub) {
  const seed = await import(pathToFileURL(join(HERE, "deliverables-seed.mjs")).href);
  const WASM_DIR = join(OFFICE, "wasm");
  const office = await import(pathToFileURL(join(WASM_DIR, "pill_office_wasm.js")).href);
  office.initSync({ module: readFileSync(join(WASM_DIR, "pill_office_wasm_bg.wasm")) });
  const apply = (b, ops) => Buffer.from(office.apply_operations(b, J(ops)));
  const MIME = {
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  const words = "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan everywhere but the Levant, where hiring ran ahead of budget by two roles and travel by a fifth.";
  let doc = office.create_blank("docx");
  const ops = [
    { op: "docx_replace_text_range", block_index: 0, start: 0, end: 0, expect_text: "", new_text: "Quarterly report to the board" },
    { op: "docx_set_paragraph_style", block_index: 0, style_id: "Title" },
  ];
  let at = 0;
  for (let s = 1; s <= 3; s++) {
    ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: `Section ${s}`, style_id: "Heading1" });
    for (let p = 0; p < 7; p++) ops.push({ op: "docx_insert_paragraph_after", block_index: at++, text: `${words} ${words} ${words}` });
  }
  doc = apply(doc, ops);
  let ar = office.create_blank("docx");
  ar = apply(ar, [
    { op: "docx_replace_text_range", block_index: 0, start: 0, end: 0, expect_text: "", new_text: "التقرير السنوي" },
    { op: "docx_set_paragraph_style", block_index: 0, style_id: "Title" },
    { op: "docx_insert_paragraph_after", block_index: 0, text: "نظرة عامة", style_id: "Heading1" },
    { op: "docx_insert_paragraph_after", block_index: 1, text: "نمت الإيرادات بنسبة ١٨٪ خلال الربع، بقيادة منطقة الخليج. وبقي الإنفاق ضمن الخطة في كل مكان باستثناء بلاد الشام، حيث تجاوز التوظيف الميزانية بوظيفتين." },
    { op: "docx_insert_paragraph_after", block_index: 2, text: "نطلب من المجلس الموافقة على بند المغرب العربي ونقل ٢٬٠٠٠ من بلاد الشام لتغطيته. التفاصيل في المصنف المرفق." },
  ]);
  const project = seed.rows(hub, "project")[0]?.id ?? null;
  const title = `Pages ${Date.now().toString(36)}`;
  seed.cmd(hub, "thread.create", { project, title, harness: "claude-code" });
  const thread = seed.rows(hub, "thread").find((t) => t.title === title)?.id;
  const reg = (name, kind, bytes) => seed.registerKept(hub, { project, thread, name, mime: MIME[kind], bytes: Buffer.from(bytes) });
  const pptx = office.create_blank("pptx");
  const docx = reg("Quarterly report.docx", "docx", doc);
  // A second revision, so Compare has two sides.
  const next = apply(doc, [{ op: "docx_insert_paragraph_after", block_index: at, text: "Signed for the finance team." }]);
  const head = seed.hubRead(hub, "deliverables.get", { deliverable: docx }).head?.id;
  const att = seed.uploadKept(hub, "Quarterly report.docx", MIME.docx, next);
  seed.cmd(hub, "deliverable.commit_revision", { deliverable: docx, content_ref: { kind: "attachment", attachment: att }, sha256: createHash("sha256").update(next).digest("hex"), byte_size: next.length, summary: "Signed", ...(head ? { expect_head: head } : {}) }, thread);
  return {
    project,
    thread,
    docx,
    arabic: reg("التقرير السنوي.docx", "docx", ar),
    families: reg("Families.docx", "docx", familiesDocx(office.create_blank("docx"), FAMILIES)),
    modern: reg("Modern report.docx", "docx", familiesDocx(office.create_blank("docx"), MODERN)),
    tnrThenCalibri: reg("Signed memo.docx", "docx", familiesDocx(office.create_blank("docx"), TNR_THEN_CALIBRI)),
    xlsx: reg("Budget.xlsx", "xlsx", seed.workbook(seed.VERSIONS[0])),
    pptx: reg("Plan.pptx", "pptx", pptx),
  };
}

async function startDemo() {
  const net = await import("node:net");
  const port = await new Promise((res, rej) => {
    const s = net.createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
  const dir = mkdtempSync(join(tmpdir(), "pill-foffice-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 120s: ${log.slice(-3000)}`)), 120_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  return { port, origin: `http://127.0.0.1:${port}`, hub: join(dir, "hub"), stop: () => demo.kill() };
}

/** Before any page script: a Pages worker answers `open` with a trap while `sessionStorage["pill.test.pagesTrap"]` is set. */
const TRAP = `(() => {
  // Observers alive (made less disconnected), so a test can see Pages leave none behind.
  const RealIO = window.IntersectionObserver;
  if (RealIO) {
    window.__ioLive = 0;
    window.IntersectionObserver = class extends RealIO {
      constructor(cb, opts) { super(cb, opts); this.__on = true; window.__ioLive++; }
      disconnect() { if (this.__on) { this.__on = false; window.__ioLive--; } return super.disconnect(); }
    };
  }
  const Real = window.Worker;
  if (!Real) return;
  window.Worker = class extends Real {
    constructor(url, opts) { super(url, opts); this.__pages = String(url).includes("foffice") || (opts && opts.name === "pill-office-pages"); }
    postMessage(msg, transfer) {
      let trap = false;
      try { trap = this.__pages && sessionStorage.getItem("pill.test.pagesTrap") === "1"; } catch {}
      if (trap && msg && msg.op === "open") {
        queueMicrotask(() => this.onmessage && this.onmessage({ data: { id: msg.id, ok: false, crashed: true, error: "unreachable" } }));
        return;
      }
      return super.postMessage(msg, transfer);
    }
  };
})();`;

/** The pack's hashed files. */
const FONT_ASSET = /\/assets\/(Carlito-Regular|Caladea-Regular|Caladea-Bold|LiberationMono-Regular|ArimoCF-Regular|TinosCF-Regular|IntosCF-Regular|IntosCF-Bold|IntosDisplayCF-Regular|CelebornCF-Regular|CelebornCF-Bold)-[\w-]+\.(woff2|ttf)$/;
/** A pack file's name before the build's content hash (`Carlito-Regular` for `/assets/Carlito-Regular-a1B2.woff2`). */
const fontStem = (u) => FONT_ASSET.exec(u)[1];
const PAGES_ASSET = new RegExp(`${FONT_ASSET.source}|f_office_wasm|foffice\\.worker|fofficeClient`);

// A skipped suite counts no test (`pass 0 · skipped 0`), so a run with no browser, or with one engine, would read as
// every engine passing: each engine not run is a skipped test of its own, its reason beside it, in the counts.
const ALL_ENGINES = ["chromium", "webkit"];
const NOT_RUN = [
  ...(BROWSER_SKIP ? ENGINES.map((engine) => [engine, BROWSER_SKIP]) : []),
  ...ALL_ENGINES.filter((engine) => !ENGINES.includes(engine)).map((engine) => [engine, `FOFFICE_ENGINES=${ENGINES.join(",")} leaves ${engine} out`]),
];
for (const [engine, why] of NOT_RUN) test(`Pages in a browser: ${engine} not run`, { skip: why }, () => {});

describe("Pages in a browser", { skip: BROWSER_SKIP }, () => {
  let demo;
  let docs;
  let pw;
  before(async () => {
    const req = createRequire(join(resolve(PW_DIR), "package.json"));
    pw = req("playwright");
    demo = await startDemo();
    docs = await seedDocs(demo.hub);
  });
  after(() => {
    demo?.stop();
    if (OUT) {
      mkdirSync(OUT, { recursive: true });
      writeFileSync(join(OUT, "foffice-report.json"), J(report, null, 1));
    }
  });

  for (const engine of ENGINES) {
    describe(engine, () => {
      let server;
      let browser;
      let ctx;
      let page;
      let pid;
      const requests = [];
      const external = [];
      const workersMade = [];
      const rec = (report.engines[engine] = { openClose: [], revisions: [], fonts: [], external: [] });
      const MAIN = "section.dlv:not([data-placement=inline])";
      const run = (expr) => page.evaluate(expr);
      const until = async (expr, ms = 30_000) => {
        const end = Date.now() + ms;
        for (;;) {
          const v = await page.evaluate(expr).catch(() => null);
          if (v) return v;
          if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 300)}`);
          await sleep(80);
        }
      };
      const go = (screen) => run(`__pill.go({ project: ${J(docs.project)}, screen: ${J(screen)} })`);
      const liveWorkers = () => page.workers().filter((w) => /foffice/.test(w.url())).length;
      const painted = (n = 1) => `!!document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="${n}"] canvas[data-painted]`)})`;
      const pageStats = (n = 1) =>
        run(`(() => { const c = document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="${n}"] canvas`)}); if (!c || !c.width) return null; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let ink = 0, left = 0, right = 0, h = 2166136261; const half = c.width / 2; for (let i = 0, p = 0; i < d.length; i += 4, p++) { const dark = d[i] < 160 || d[i + 1] < 160 || d[i + 2] < 160; if (dark) { ink++; if ((p % c.width) < half) left++; else right++; } h = Math.imul(h ^ (d[i] + 3 * d[i + 1] + 7 * d[i + 2]), 16777619) >>> 0; } return { w: c.width, h: c.height, ink, left, right, hash: h }; })()`);
      const press = (words) => run(`(() => { const b = [...document.querySelectorAll(${J(`${MAIN} .dlv-office-viewswitch button, ${MAIN} .dlv-pages-error button, button[aria-label=Undo], button[aria-label=Redo]`)})].find((x) => (x.textContent.trim() === ${J(words)} || x.getAttribute("aria-label") === ${J(words)}) && x.getClientRects().length > 0); if (!b || b.disabled) return false; b.click(); return true; })()`);
      const toPages = async () => {
        assert.ok(await press("Pages"), "a Pages button");
        const end = Date.now() + 60_000;
        for (;;) {
          const s = await run(`(() => { const e = document.querySelector(${J(`${MAIN} .dlv-pages-error`)}); return ${painted(1)} ? "painted" : e ? "error: " + (e.dataset.reason ?? "") : null; })()`).catch(() => null);
          if (s === "painted") return;
          if (s && !(await run(`sessionStorage.getItem("pill.test.pagesTrap") === "1"`))) throw new Error(`Pages failed: ${s}`);
          if (Date.now() > end) throw new Error(`page 1 not painted in time (${s})`);
          await sleep(100);
        }
      };
      const toEdit = async (word = "Edit") => {
        assert.ok(await press(word), `a ${word} button`);
        await until(`!document.querySelector(${J(`${MAIN} .dlv-pages`)}) && !!document.querySelector(${J(`${MAIN} .dlv-office-doc`)})`);
        const end = Date.now() + 10_000;
        while (liveWorkers() > 0 && Date.now() < end) await sleep(50);
      };
      const gc = async () => {
        if (engine === "chromium") {
          const cdp = await ctx.newCDPSession(page);
          await cdp.send("HeapProfiler.collectGarbage").catch(() => {});
          // Critical pressure purges what V8's collector does not reach (PartitionAlloc, Blink and Skia caches), so a
          // baseline and a later reading are taken after the same purge.
          await cdp.send("Memory.simulatePressureNotification", { level: "critical" }).catch(() => {});
          await cdp.detach().catch(() => {});
        }
        await sleep(700);
      };
      /** The browser's memory, the median of three readings a moment apart (WebKit's collector runs when it will). */
      const memMB = async () => {
        const v = [];
        for (let i = 0; i < 3; i++) {
          if (i) await sleep(400);
          v.push(treeMB(pid));
        }
        return v.sort((a, b) => a - b)[1];
      };
      const shot = async (name) => {
        if (!OUT) return;
        mkdirSync(OUT, { recursive: true });
        await page.screenshot({ path: join(OUT, `${engine}-${name}.png`) });
      };
      /** A lossless crop at the page's own scale (2 device pixels a CSS pixel): `clip` in CSS pixels. */
      const crop = async (name, clip) => {
        if (!OUT || !clip || clip.width < 1 || clip.height < 1) return;
        mkdirSync(join(OUT, "crops"), { recursive: true });
        await page.screenshot({ path: join(OUT, "crops", `${engine}-${name}.png`), clip, scale: "device", type: "png", animations: "disabled" });
      };
      /** The top `share` of a page of Pages, in CSS pixels. */
      const pageTop = (n, share) =>
        run(`(() => { const r = document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="${n}"]`)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(Math.max(r.top, 0)), width: Math.round(r.width), height: Math.round(r.height * ${share}) }; })()`);
      const openDoc = async (id, kind = "docx") => {
        await go({ kind: "deliverable", id });
        const sel = { docx: `${MAIN} .dlv-office .dlv-office-doc`, xlsx: `${MAIN} .dlv-office .dlv-grid td`, pptx: `${MAIN} .dlv-office .dlv-office-deck img` }[kind];
        await until(`!!document.querySelector(${J(sel)})`, 45_000);
        await sleep(300);
      };

      before(async () => {
        const type = pw[engine];
        server = await type.launchServer({ headless: true });
        pid = server.process().pid;
        browser = await type.connect(server.wsEndpoint());
        rec.version = browser.version();
        ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        await ctx.addInitScript(TRAP);
        // Anything for another origin is written down and refused: none may be asked.
        await ctx.route("**/*", (route) => {
          const url = route.request().url();
          if (url.startsWith("data:") || url.startsWith("blob:") || new URL(url).origin === demo.origin) return route.continue();
          external.push(url);
          return route.abort();
        });
        ctx.on("request", (r) => requests.push(r.url()));
        page = await ctx.newPage();
        page.on("worker", (w) => /foffice/.test(w.url()) && workersMade.push(w.url()));
        const res = await page.goto(`${demo.origin}/?mode=ink`);
        rec.documentHeaders = Object.fromEntries(Object.entries(res.headers()).filter(([k]) => /cross-origin/.test(k)));
        await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock')`, 60_000);
      });
      after(async () => {
        rec.external = [...new Set(external)];
        rec.workersMade = workersMade.length;
        await browser?.close().catch(() => {});
        await server?.close().catch(() => {});
      });

      test("boot, a workbook, a deck and a document in Edit fetch nothing of Pages; no COOP/COEP", { timeout: 240_000 }, async () => {
        await openDoc(docs.xlsx, "xlsx");
        await openDoc(docs.pptx, "pptx");
        await openDoc(docs.docx, "docx");
        // Canvas first (Iter 1.6): at every width, 1440 x 900 included, a document with headings starts with its outline
        // folded behind the Outline button, set apart from Edit | Pages by its rule: one box each, unpressed, the pane hidden.
        // Computed, not read from the CSS, so a later rule that wins the cascade fails here.
        await until(`!!document.querySelector(${J(OUTLINE_SEP(MAIN))})`, 15_000);
        assert.deepEqual(await run(`[${J(OUTLINE_SEP(MAIN))}, ${J(OUTLINE_TOGGLE(MAIN))}].map((s) => document.querySelector(s)?.getClientRects().length)`), [1, 1], "the Outline rule and button show at 1440 x 900");
        assert.equal(await run(`document.querySelector(${J(OUTLINE_TOGGLE(MAIN))}).getAttribute("aria-expanded")`), "false", "Outline starts unpressed");
        assert.deepEqual(await run(`(() => { const o = document.querySelector(${J(`${MAIN} .dlv-office-outline`)}); return [!!o, o?.getClientRects().length]; })()`), [true, 0], "the outline is there, folded away");
        assert.deepEqual(requests.filter((u) => PAGES_ASSET.test(u)), [], "no font, worker, client or .wasm of Pages");
        assert.equal(workersMade.length, 0, "no Pages worker started");
        assert.equal(await run("crossOriginIsolated"), false);
        assert.deepEqual(rec.documentHeaders, {}, "no Cross-Origin-* header on the page");
        const sw = await run(`[...document.querySelectorAll(${J(`${MAIN} .dlv-office-viewswitch button`)})].map((b) => [b.textContent.trim(), b.getAttribute("aria-pressed")])`);
        assert.deepEqual(sw, [["Edit", "true"], ["Pages", "false"]]);
        assert.equal(await run(`document.querySelector(${J(`${MAIN} .dlv-office-viewswitch`)}).getAttribute("role")`), "group");
        await shot("edit");
      });

      test("Pages paints every page from this origin alone; the chip counts them", { timeout: 240_000 }, async () => {
        const from = requests.length;
        await toPages();
        const s = await pageStats(1);
        assert.ok(s && s.ink > 2000, `page 1 has ink: ${J(s)}`);
        const chip = await until(`document.querySelector(${J(`${MAIN} .dlv-office-pagechip`)})?.dataset.pages`);
        // What a screen reader hears: the chip's text less what is aria-hidden (the drawn " / "), spaces kept as they are.
        const heard = await run(`(() => { const out = []; const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) out.push(c.data); else if (c.nodeType === 1 && c.getAttribute("aria-hidden") !== "true") walk(c); } }; walk(document.querySelector(${J(`${MAIN} .dlv-office-pagechip`)})); return out.join(""); })()`);
        assert.match(heard.trim(), /^Page 1 of \d+$/, `a screen reader hears "Page 1 of N", a space each side of "of": ${J(heard)}`);
        assert.match(chip, /^1 \/ (?:[2-9]|[1-9]\d+)$/, `a multi-page count: ${chip}`);
        assert.equal(liveWorkers(), 1);
        assert.equal(await run(`document.querySelector(${J(`${MAIN} .dlv-pages`)}).dataset.fontGaps ?? ""`), "", "every letter has a face");
        const fonts = requests.slice(from).filter((u) => FONT_ASSET.test(u));
        rec.fonts = fonts.map((u) => u.split("/").pop());
        // A Calibri document (bold headings) needs Celeborn CF Regular and Bold alone: never Carlito, which its text would
        // be drawn with at other advances, and nothing else, megabytes fetched for nothing (a change in F-Office's
        // warning words would walk a drawn style on to Caladea and Tinos CF unseen).
        assert.deepEqual(fonts.map(fontStem).sort(), ["CelebornCF-Bold", "CelebornCF-Regular"], `Celeborn CF only: ${J(rec.fonts)}`);
        for (const u of requests.slice(from)) assert.ok(u.startsWith(demo.origin) || u.startsWith("data:") || u.startsWith("blob:"), u);
        assert.deepEqual(external, [], "nothing for another origin, ever");
        // The last page comes near and is painted too.
        const total = Number(chip.split("/")[1]);
        await run(`document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="${total}"]`)}).scrollIntoView()`);
        await until(painted(total), 30_000);
        await until(`document.querySelector(${J(`${MAIN} .dlv-office-pagechip`)})?.dataset.pages === ${J(`${total} / ${total}`)}`, 5_000);
        await run(`document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="1"]`)}).scrollIntoView()`);
        // Page 1 gave its pixels back while the last page was in view: it is painted again as it comes back.
        await until(painted(1), 30_000);
        await shot("pages-latin");
      });

      test("Edit → staged edit → Pages shows it; Undo and Redo redraw; back in Edit the edit and its history are kept", { timeout: 240_000 }, async () => {
        const before0 = await pageStats(1);
        await toEdit();
        assert.equal(liveWorkers(), 0, "leaving Pages ends its worker");
        // An edit left open in its box: Pages stages it first.
        await run(`(() => { const p = document.querySelector(${J(`${MAIN} .dlv-office-doc [data-block="2"] [data-text]`)}); p.scrollIntoView({ block: "center" }); p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); return true; })()`);
        await until(`!!document.querySelector(${J(`${MAIN} .dlv-office-edit`)})`);
        await run(`(() => { const t = document.querySelector(${J(`${MAIN} .dlv-office-edit`)}); t.focus(); t.setSelectionRange(0, 0); return true; })()`);
        await page.keyboard.insertText("STAGED BEFORE PAGES. ");
        await toPages();
        const staged = await pageStats(1);
        assert.notEqual(staged.hash, before0.hash, "the staged edit is on the page");
        await shot("pages-staged");
        await crop("pages-staged-100", await pageTop(1, 0.22));
        assert.ok(await press("Undo"), "Undo, from Pages");
        await until(`(() => { const c = document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="1"] canvas[data-painted]`)}); return !!c; })()`);
        let s;
        for (const end = Date.now() + 30_000; Date.now() < end; await sleep(150)) if ((s = await pageStats(1)) && s.hash === before0.hash) break;
        assert.equal(s?.hash, before0.hash, "Undo redraws the page as it was");
        assert.ok(await press("Redo"));
        for (const end = Date.now() + 30_000; Date.now() < end; await sleep(150)) if ((s = await pageStats(1)) && s.hash === staged.hash) break;
        assert.equal(s?.hash, staged.hash, "Redo redraws it with the edit");
        await toEdit();
        const text = await run(`document.querySelector(${J(`${MAIN} .dlv-office-doc [data-block="2"] [data-text]`)}).textContent`);
        assert.ok(text.startsWith("STAGED BEFORE PAGES. "), text);
        assert.equal(await run(`document.querySelector("button[aria-label=Undo]")?.disabled`), false, "its undo step is still there");
        assert.equal(await run(`document.querySelectorAll(${J(`${MAIN} canvas`)}).length`), 0, "no canvas left behind");
      });

      test("5 x open/close: every worker ended, the browser's memory bounded", { timeout: 300_000 }, async () => {
        const samples = [];
        const vm = [];
        const observers = await run("window.__ioLive");
        for (let i = 0; i < 5; i++) {
          await toPages();
          assert.equal(await run("window.__ioLive"), observers + 1, `round ${i + 1}: Pages watches its pages with one observer`);
          await toEdit();
          assert.equal(liveWorkers(), 0, `round ${i + 1}: the worker ended`);
          assert.equal(await run("window.__ioLive"), observers, `round ${i + 1}: its observer disconnected`);
          assert.equal(await run(`document.querySelectorAll(${J(`${MAIN} canvas`)}).length`), 0, `round ${i + 1}: no canvas left`);
          await gc();
          samples.push(await memMB());
          vm.push(treeVmGB(pid));
        }
        rec.openClose = samples;
        rec.openCloseVmGB = vm;
        rec.openCloseGrowthMB = +(samples[4] - samples[0]).toFixed(1);
        console.log(`${engine} 5x open/close PSS MB ${J(samples)} growth ${rec.openCloseGrowthMB}; virtual GB ${J(vm)}`);
        assert.ok(rec.openCloseGrowthMB < GROWTH_MB[engine], `grew ${rec.openCloseGrowthMB} MB (most ${GROWTH_MB[engine]})`);
      });

      test("5 x revision switch in Pages: one worker at a time, recycled, memory bounded", { timeout: 300_000 }, async () => {
        const made = workersMade.length;
        await gc();
        const baseline = await memMB();
        const vmBefore = treeVmGB(pid);
        await toPages();
        const samples = [];
        const redrew = [];
        let most = 0;
        try {
          for (let i = 0; i < 5; i++) {
            const was = (await pageStats(1)).hash;
            assert.ok(await press(i % 2 === 0 ? "Undo" : "Redo"), `round ${i + 1}`);
            let s;
            for (const end = Date.now() + 30_000; Date.now() < end; await sleep(120)) if ((s = await pageStats(1)) && s.hash !== was) break;
            redrew.push(s?.hash !== was);
            // A recycled worker's close event may trail its terminate() by a moment.
            for (const end = Date.now() + 5_000; liveWorkers() > 1 && Date.now() < end; ) await sleep(50);
            most = Math.max(most, liveWorkers());
            const left = await run(`({ canvases: document.querySelectorAll(${J(`${MAIN} canvas`)}).length, pages: document.querySelectorAll(${J(`${MAIN} .dlv-pages-page`)}).length })`);
            assert.equal(left.canvases, left.pages, `round ${i + 1}: no canvas of an older revision left (${J(left)})`);
            await gc();
            samples.push(await memMB());
          }
        } finally {
          // Back to the edit staged (rounds 1, 3 and 5 were Undo), and back to Edit, whatever was asserted.
          await press("Redo");
          await sleep(500);
          await until(painted(1), 30_000).catch(() => {});
          await toEdit().catch(() => {});
        }
        // The worker is gone and the canvases zeroed, but Chromium hands their pages back to the system a few seconds later
        // (PartitionAlloc's reclaimer, the compositor's shared memory): a reading right after leaving Pages runs ahead of
        // that. Read again for up to ~10s, done at the first reading under the bound; a real leak stays over it throughout.
        let after;
        const settle = [];
        for (let i = 0, end = Date.now() + 10_000; ; i++) {
          await gc();
          settle.push((after = await memMB()));
          if (after - baseline < GROWTH_MB[engine] || i >= 4 || Date.now() > end) break;
          await sleep(1_000);
        }
        rec.revisionVmGB = { before: vmBefore, after: treeVmGB(pid) };
        rec.revisions = samples;
        rec.revisionBaselineMB = baseline;
        rec.revisionAfterMB = after;
        rec.revisionSettleMB = settle;
        rec.revisionGrowthMB = +(after - baseline).toFixed(1);
        rec.revisionWorkers = workersMade.length - made;
        console.log(`${engine} 5x revision PSS MB in Pages ${J(samples)}; Edit before ${baseline} after ${after} growth ${rec.revisionGrowthMB} (settle ${J(settle)}); workers started ${rec.revisionWorkers}`);
        assert.deepEqual(redrew, [true, true, true, true, true], "every revision redrew the page");
        assert.ok(most <= 1, `at most one Pages worker alive (${most})`);
        assert.ok(rec.revisionWorkers >= 2, "6 documents on one view: the worker was recycled");
        assert.equal(liveWorkers(), 0);
        assert.ok(rec.revisionGrowthMB < GROWTH_MB[engine], `grew ${rec.revisionGrowthMB} MB from Edit before to Edit after (most ${GROWTH_MB[engine]})`);
      });

      test("a worker that stops: a calm notice, Try again and Switch to Edit; the staged edit untouched", { timeout: 240_000 }, async () => {
        if (await run(`!!document.querySelector(${J(`${MAIN} .dlv-pages`)})`)) await toEdit();
        try {
          await crashAndRecover();
        } finally {
          await run(`(sessionStorage.removeItem("pill.test.pagesTrap"), true)`).catch(() => {});
        }
      });

      const crashAndRecover = async () => {
        await run(`(sessionStorage.setItem("pill.test.pagesTrap", "1"), true)`);
        assert.ok(await press("Pages"));
        await until(`!!document.querySelector(${J(`${MAIN} .dlv-pages-error[role=alert]`)})`);
        const actions = await run(`[...document.querySelectorAll(${J(`${MAIN} .dlv-pages-error button`)})].map((b) => b.textContent.trim())`);
        assert.deepEqual(actions, ["Try again", "Switch to Edit"]);
        assert.equal(await run(`document.querySelector("button[aria-label=Undo]")?.disabled`), false, "edits still staged");
        await shot("pages-error");
        await crop("pages-error-100", await run(`(() => { const r = document.querySelector(${J(`${MAIN} .dlv-pages-error`)}).getBoundingClientRect(); return { x: Math.round(r.left - 8), y: Math.round(r.top - 8), width: Math.round(r.width + 16), height: Math.round(r.height + 16) }; })()`));
        await run(`(sessionStorage.removeItem("pill.test.pagesTrap"), true)`);
        assert.ok(await press("Try again"));
        await until(painted(1), 60_000);
        await run(`(sessionStorage.setItem("pill.test.pagesTrap", "1"), true)`);
        await toEdit();
        assert.ok(await press("Pages"));
        await until(`!!document.querySelector(${J(`${MAIN} .dlv-pages-error`)})`);
        await toEdit("Switch to Edit");
        await run(`(sessionStorage.removeItem("pill.test.pagesTrap"), true)`);
        const text = await run(`document.querySelector(${J(`${MAIN} .dlv-office-doc [data-block="2"] [data-text]`)}).textContent`);
        assert.ok(text.includes("STAGED BEFORE PAGES."), "the edit is still there");
      };

      test("Arabic paints right to left, joined, with no tofu boxes left blank", { timeout: 240_000 }, async () => {
        await openDoc(docs.arabic);
        await toPages();
        const s = await pageStats(1);
        assert.ok(s.ink > 1500, `ink: ${J(s)}`);
        // The title is a left-to-right paragraph; the heading and the body are right-to-left, set against the right margin.
        assert.ok(s.right > s.ink * 0.15, `the right-to-left paragraphs are drawn, against the right margin: ${J(s)}`);
        rec.arabic = s;
        const gaps = await run(`document.querySelector(${J(`${MAIN} .dlv-pages`)}).dataset.fontGaps ?? ""`);
        // Every Arabic letter has a face: no run left out, no empty boxes. The one gap said is the fixture's ٪ (U+066A),
        // which Arimo CF and Tinos CF as pinned draw blank (compatifont/compatifont#98; officeFonts.ts OFFICE_BLANK_GLYPHS).
        const said = gaps.split(" | ").filter(Boolean);
        rec.arabicGaps = said;
        assert.ok(said.length > 0 && said.every((g) => /^font .+ is drawn with (Arimo|Tinos) CF, which draws U\+066A ARABIC PERCENT SIGN blank \(1 in the document, in any font\)$/.test(g)), `only ٪ is said, as drawn blank (${gaps})`);
        await shot("pages-arabic");
        await crop("pages-arabic-100", await pageTop(1, 0.3));
        await toEdit();
      });

      test("families with no twin of their own (Calibri Light, Tahoma right to left, Segoe UI, Consolas): no text left undrawn", { timeout: 240_000 }, async () => {
        const from = requests.length;
        await openDoc(docs.families);
        await toPages();
        const gaps = await run(`document.querySelector(${J(`${MAIN} .dlv-pages`)}).dataset.fontGaps ?? ""`);
        assert.equal(gaps, "", `every run has a face (${gaps})`);
        const s = await pageStats(1);
        assert.ok(s.right > 300, `the right-to-left Tahoma paragraph is drawn against the right margin: ${J(s)}`);
        const familyFonts = requests.slice(from).filter((u) => FONT_ASSET.test(u));
        rec.familiesFonts = familyFonts.map((u) => u.split("/").pop());
        // Carlito (Calibri's, behind the paragraph marks: no text is set in it), Caladea (Calibri Light's, Segoe UI's
        // and Consolas' next family, Cambria) and Tinos CF (Tahoma's Arabic, walking past Caladea's missing glyphs):
        // each once, nothing else.
        assert.deepEqual(familyFonts.map(fontStem).sort(), ["Caladea-Regular", "Carlito-Regular", "TinosCF-Regular"], `exactly the fixture's twins: ${J(rec.familiesFonts)}`);
        await crop("pages-families-100", await pageTop(1, 0.25));
        await toEdit();
      });

      test("today's Word defaults (Aptos Display, Aptos, bold Aptos): their own twins, each once, from this origin, painted crisp", { timeout: 240_000 }, async () => {
        const from = requests.length;
        await openDoc(docs.modern);
        await toPages();
        const gaps = await run(`document.querySelector(${J(`${MAIN} .dlv-pages`)}).dataset.fontGaps ?? ""`);
        assert.equal(gaps, "", `every run has a face (${gaps})`);
        const s = await pageStats(1);
        assert.ok(s && s.ink > 2000, `page 1 has ink: ${J(s)}`);
        // Crisp: the canvas has a device pixel for each of its CSS pixels' device pixels (no upscaled bitmap).
        const px = await run(`(() => { const c = document.querySelector(${J(`${MAIN} .dlv-pages-page[data-page="1"] canvas`)}); const r = c.getBoundingClientRect(); return { w: c.width, css: r.width, dpr: devicePixelRatio }; })()`);
        const want = px.css * Math.min(Math.max(px.dpr, 1), 2);
        assert.ok(Math.abs(px.w - want) <= Math.max(2, want * 0.01), `backing store at the shown resolution (a whole dpi's rounding): ${J(px)}`);
        const fonts = requests.slice(from).filter((u) => FONT_ASSET.test(u));
        rec.modernFonts = fonts.map((u) => u.split("/").pop());
        // Carlito (Calibri's, behind the paragraph marks), Intos CF Regular and Bold (Aptos), Intos Display CF (Aptos
        // Display): each once; never Celeborn CF (no text is set in Calibri), nor Caladea or Tinos CF, which a walk past
        // a twin not taken would fetch.
        assert.deepEqual(fonts.map(fontStem).sort(), ["Carlito-Regular", "IntosCF-Bold", "IntosCF-Regular", "IntosDisplayCF-Regular"], `Aptos's twins only: ${J(rec.modernFonts)}`);
        for (const u of requests.slice(from)) assert.ok(u.startsWith(demo.origin) || u.startsWith("data:") || u.startsWith("blob:"), u);
        assert.deepEqual(external, [], "nothing for another origin, ever");
        await shot("pages-modern");
        await crop("pages-modern-100", await pageTop(1, 0.25));
        await toEdit();
      });

      test("one worker, two documents: Times New Roman, then (Undo) Calibri text: Celeborn CF fetched for it, nothing twice", { timeout: 240_000 }, async () => {
        await openDoc(docs.tnrThenCalibri);
        // An edit that empties the Calibri paragraph, left open in its box: Pages stages it, and lays out no Calibri text.
        await run(`(() => { const p = document.querySelector(${J(`${MAIN} .dlv-office-doc [data-block="1"] [data-text]`)}); p.scrollIntoView({ block: "center" }); p.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); return true; })()`);
        await until(`!!document.querySelector(${J(`${MAIN} .dlv-office-edit`)})`);
        await run(`(() => { const t = document.querySelector(${J(`${MAIN} .dlv-office-edit`)}); t.focus(); t.select(); return true; })()`);
        await page.keyboard.press("Backspace");
        const made = workersMade.length;
        const from = requests.length;
        await toPages();
        const first = requests.slice(from).filter((u) => FONT_ASSET.test(u)).map(fontStem).sort();
        rec.tnrFonts = first;
        // Tinos CF (the text) and Carlito (Calibri, behind the marks and the emptied paragraph): no Calibri text yet.
        assert.deepEqual(first, ["Carlito-Regular", "TinosCF-Regular"], `the first document's own: ${J(first)}`);
        const was = (await pageStats(1)).hash;
        const mid = requests.length;
        assert.ok(await press("Undo"), "Undo, from Pages: the Calibri paragraph is back");
        let s;
        for (const end = Date.now() + 30_000; Date.now() < end; await sleep(150)) if ((s = await pageStats(1)) && s.hash !== was) break;
        assert.notEqual(s?.hash, was, "the page redrew with the Calibri paragraph");
        await until(painted(1), 30_000);
        const second = requests.slice(mid).filter((u) => FONT_ASSET.test(u)).map(fontStem).sort();
        rec.calibriAfterTnrFonts = second;
        // A renderer kept with Tinos CF would draw the Calibri text with it as a fallback and ask for nothing: Celeborn CF
        // is fetched only when the second document's renderer starts empty. Tinos CF and Carlito come from the worker's
        // bytes, not the network.
        assert.deepEqual(second, ["CelebornCF-Regular"], `Celeborn CF alone, nothing fetched twice: ${J(second)}`);
        assert.equal(workersMade.length - made, 1, "both documents in one worker");
        assert.equal(liveWorkers(), 1);
        assert.equal(await run(`document.querySelector(${J(`${MAIN} .dlv-pages`)}).dataset.fontGaps ?? ""`), "", "every letter has a face");
        for (const u of requests.slice(from)) assert.ok(u.startsWith(demo.origin) || u.startsWith("data:") || u.startsWith("blob:"), u);
        await crop("pages-tnr-then-calibri-100", await pageTop(1, 0.2));
        await toEdit();
      });

      test("Compare is Text | Pages on each side; both in Pages run two workers; leaving ends both; a card has no switch and starts nothing", { timeout: 240_000 }, async () => {
        await go({ kind: "deliverable", id: docs.docx, view: "compare" });
        const cmp = "section.dlv[data-placement=compare]";
        await until(`document.querySelectorAll(${J(`${cmp} .dlv-office-viewswitch`)}).length === 2`, 45_000);
        // Each side of Compare has its own switch, read-only; a narrow surface shows one side at a time.
        const sw = await run(`[...document.querySelectorAll(${J(`${cmp} .dlv-office-viewswitch`)})].map((g) => [...g.querySelectorAll("button")].map((b) => b.textContent.trim()).join("|"))`);
        assert.deepEqual(sw, ["Text|Pages", "Text|Pages"]);
        assert.equal(await run(`document.querySelectorAll(${J(`${cmp} .dlv-office-fmt`)}).length`), 0, "no edit tools");
        // Both sides in Pages: a worker each, each side laid out, the side shown painted (a side not shown keeps no pixels).
        await run(`[...document.querySelectorAll(${J(`${cmp} .dlv-office-viewswitch button`)})].filter((b) => b.textContent.trim() === "Pages").forEach((b) => b.click())`);
        await until(`document.querySelectorAll(${J(`${cmp} .dlv-pages-page[data-page="1"]`)}).length === 2`, 60_000);
        await until(`[...document.querySelectorAll(${J(`${cmp} .dlv-pages-page[data-page="1"] canvas[data-painted]`)})].some((c) => c.getClientRects().length > 0)`, 60_000);
        assert.equal(liveWorkers(), 2, "two sides, two workers");
        rec.compareWorkers = liveWorkers();
        await shot("pages-readonly");
        const box = await run(`(() => { const g = [...document.querySelectorAll(${J(`${cmp} .dlv-office-viewswitch`)})].find((x) => x.getClientRects().length > 0); const r = g.closest(".dlv-office-docwrap").getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(Math.min(r.height, 340)) }; })()`);
        await crop("pages-readonly-100", box);
        await go({ kind: "thread", id: docs.thread });
        const card = `.dlc[data-deliverable="${docs.docx}"]`;
        await until(`!!document.querySelector(${J(card)})`, 45_000);
        await sleep(1500);
        const end = Date.now() + 10_000;
        while (liveWorkers() > 0 && Date.now() < end) await sleep(50);
        assert.equal(await run(`document.querySelectorAll(".dlc .dlv-office-viewswitch, section.dlv[data-placement=inline] .dlv-office-viewswitch").length`), 0);
        assert.equal(liveWorkers(), 0, "leaving Compare ended both; a card starts none");
        assert.equal(await run("document.querySelectorAll('.dlv-pages canvas').length"), 0, "no page canvas left");
      });

      test("phone (390 x 844, a finger): the switch is a finger's size, nothing overflows, Latin and Arabic pages fit", { timeout: 240_000 }, async () => {
        const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: engine === "chromium", colorScheme: "light" });
        await phone.addInitScript("globalThis.__PILL_TEST__ = true;");
        const pg = await phone.newPage();
        try {
          await pg.goto(`${demo.origin}/?mode=paper`);
          await pg.waitForFunction(() => typeof globalThis.__pill !== "undefined", null, { timeout: 60_000 });
          for (const [id, name] of [
            [docs.docx, "phone-pages-latin"],
            [docs.arabic, "phone-pages-arabic"],
          ]) {
            await pg.evaluate(`__pill.go({ project: ${J(docs.project)}, screen: ${J({ kind: "deliverable", id })} })`);
            await pg.waitForFunction((m) => !!document.querySelector(`${m} .dlv-office-viewswitch`), MAIN, { timeout: 45_000 });
            // Under 900px of surface the outline folds behind its button, set apart from Edit | Pages by its rule: one box each.
            await pg.waitForFunction((sel) => !!document.querySelector(sel), OUTLINE_SEP(MAIN), { timeout: 15_000 });
            const folded = await pg.evaluate((sels) => sels.map((s) => document.querySelector(s)?.getClientRects().length), [OUTLINE_SEP(MAIN), OUTLINE_TOGGLE(MAIN)]);
            assert.deepEqual(folded, [1, 1], `the Outline rule and button show on a phone (${name})`);
            const sizes = await pg.evaluate((m) => [...document.querySelectorAll(`${m} .dlv-office-viewswitch button`)].map((b) => Math.round(b.getBoundingClientRect().height)), MAIN);
            for (const h of sizes) assert.ok(h >= 44, `a finger's height: ${h}`);
            await pg.evaluate((m) => [...document.querySelectorAll(`${m} .dlv-office-viewswitch button`)].find((b) => b.textContent.trim() === "Pages").click(), MAIN);
            await pg.waitForFunction((m) => !!document.querySelector(`${m} .dlv-pages-page[data-page="1"] canvas[data-painted]`), MAIN, { timeout: 60_000 });
            const fit = await pg.evaluate((m) => {
              const p = document.querySelector(`${m} .dlv-pages-page`).getBoundingClientRect();
              const s = document.querySelector(`${m} .dlv-office-docwrap`);
              const r = s.getBoundingClientRect();
              return { overflow: document.documentElement.scrollWidth > innerWidth + 1 || s.scrollWidth > s.clientWidth + 1, left: Math.round(p.left - r.left), right: Math.round(r.right - p.right) };
            }, MAIN);
            assert.equal(fit.overflow, false, J(fit));
            assert.ok(fit.left >= 8 && fit.right >= 8, `8px from each edge: ${J(fit)}`);
            if (OUT) await pg.screenshot({ path: join(OUT, `${engine}-${name}.png`) });
          }
        } finally {
          await phone.close();
        }
      });
    });
  }
});
