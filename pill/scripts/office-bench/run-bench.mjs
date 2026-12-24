#!/usr/bin/env node
// Multi-engine browser qualification bench (run on boat.dev only: `job_start` with `sandbox: {}`).
//
//   node run-bench.mjs [--engines a,b] [--browsers chromium,webkit] [--fixtures f1,f2] [--out out/results.json]
//
// For every engine x browser it measures: cold load (time to engine ready + every byte fetched, gzip/brotli sizes of
// what was fetched), per-fixture open/render/first-paint, peak memory of the browser's whole process tree (PSS) over
// a baseline page, a no-op round-trip, an edited round-trip and a second save of the edited file (validated with
// validate-roundtrip.mjs), 5x open/close memory growth, Arabic/RTL rendering, external network attempts (a local
// proxy refuses and logs every non-loopback request, workers included), and whether it runs without COOP/COEP
// (the server sends neither header; crossOriginIsolated is recorded).
import { chromium, webkit } from "playwright";
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, statSync } from "node:fs";
import { gzipSync, brotliCompressSync, constants as zc } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./bench/server.mjs";
import { sampler, treeMemMB } from "./bench/proc-mem.mjs";
import { validateRoundTrip } from "./validate-roundtrip.mjs";
import { buildAll } from "./generate-corpus.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const ENGINES = (args.engines || "p10node-0.22,p10node-0.20,ironcalc,univer-ironcalc,f-office,oxidocs,betteroffice").split(",");
const BROWSERS = (args.browsers || "chromium,webkit").split(",");
const OUT = join(ROOT, args.out || "out/results.json");
const STEP_TIMEOUT = Number(args.timeout || 180000);
mkdirSync(join(ROOT, "out/shots"), { recursive: true });
mkdirSync(join(ROOT, "out/saved"), { recursive: true });
mkdirSync(join(ROOT, "out/fonts"), { recursive: true });
mkdirSync(join(ROOT, "out/www"), { recursive: true });

// ---------------------------------------------------------------------------------------------------- preparation
const manifest = JSON.parse(readFileSync(join(ROOT, "corpus/manifest.json"), "utf8"));
if (!existsSync(join(ROOT, "corpus/large-grid.xlsx"))) {
  for (const f of buildAll()) if (f.generatedOnly) writeFileSync(join(ROOT, "corpus", f.file), f.bytes);
}
let FIXTURES = manifest.fixtures;
if (args.fixtures) FIXTURES = FIXTURES.filter((f) => args.fixtures.split(",").includes(f.file));
const extOf = (f) => f.file.split(".").pop();
const STRESS = { xlsx: "large-grid.xlsx", docx: "complex-contract.docx", pptx: "complex-deck.pptx" };

/** Local font files for engines that need font bytes (F-Office): any sans and any Arabic-capable face on the box. */
function prepareFonts() {
  const want = [["sans.ttf", /(DejaVuSans|LiberationSans-Regular|NotoSans-Regular)\.ttf$/], ["arabic.ttf", /(NotoNaskhArabic-Regular|NotoSansArabic-Regular|DejaVuSans)\.ttf$/]];
  const files = [];
  const walk = (d, depth = 0) => { if (depth > 6 || !existsSync(d)) return; for (const n of readdirSync(d)) { const p = join(d, n); try { statSync(p).isDirectory() ? walk(p, depth + 1) : files.push(p); } catch {} } };
  walk("/usr/share/fonts");
  const got = {};
  for (const [name, re] of want) { const f = files.find((p) => re.test(p)); if (f) { copyFileSync(f, join(ROOT, "out/fonts", name)); got[name] = f; } }
  return got;
}

async function bundleUniver() {
  if (!ENGINES.includes("univer-ironcalc")) return null;
  const r = await build({ entryPoints: [join(ROOT, "engines/univer-ironcalc.src.mjs")], bundle: true, format: "esm", minify: true, outfile: join(ROOT, "out/www/univer-ironcalc.bundle.js"), platform: "browser", define: { "process.env.NODE_ENV": '"production"' }, metafile: true, logLevel: "error", loader: { ".css": "empty" } });
  const inputs = Object.keys(r.metafile.inputs).filter((p) => p.includes("node_modules"));
  const pkgs = new Set(inputs.map((p) => { const m = p.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/); return m && m[1]; }).filter(Boolean));
  return { bundledPackages: [...pkgs].sort() };
}

/** Licence of each package an engine loads, from installed package.json (its declared deps, transitively). */
function licenses(pkgs, extra = []) {
  const seen = new Map();
  const visit = (name) => {
    if (seen.has(name)) return;
    const pj = join(ROOT, "node_modules", name, "package.json");
    if (!existsSync(pj)) { seen.set(name, { version: null, license: "NOT INSTALLED" }); return; }
    const j = JSON.parse(readFileSync(pj, "utf8"));
    seen.set(name, { version: j.version, license: typeof j.license === "object" ? j.license.type : j.license || "UNKNOWN" });
    for (const d of Object.keys(j.dependencies || {})) visit(d);
  };
  for (const p of [...pkgs, ...extra]) visit(p);
  const list = [...seen].map(([name, v]) => ({ name, ...v }));
  const flagged = list.filter((x) => !/^(MIT|ISC|BSD-[23]-Clause|0BSD|Apache-2\.0|\(?MIT OR Apache-2\.0\)?|Apache-2\.0 OR MIT|\(Apache-2\.0 AND OFL-1\.1\)|Unlicense|CC0-1\.0|BlueOak-1\.0\.0|Python-2\.0|Zlib)$/i.test(x.license));
  return { packages: list.length, list, flagged };
}

/** A proxy every browser request goes through except loopback: it refuses and logs the request. */
function startTrapProxy() {
  const hits = [];
  const srv = createServer((req, res) => { hits.push({ url: req.url, at: Date.now() }); res.writeHead(403); res.end(); });
  srv.on("connect", (req, sock) => { hits.push({ url: `CONNECT ${req.url}`, at: Date.now() }); sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ port: srv.address().port, hits, close: () => srv.close() })));
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${what}`)), ms))]);
const sizes = (buf) => ({ raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, brotli: brotliCompressSync(buf, { params: { [zc.BROTLI_PARAM_QUALITY]: 11 } }).length });

// -------------------------------------------------------------------------------------------------------- bench
async function benchEngine(engine, browserName, ctx) {
  const { server, proxy } = ctx;
  const type = browserName === "chromium" ? chromium : webkit;
  const bs = await type.launchServer({ headless: true, proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: "127.0.0.1,localhost" } });
  const pid = bs.process().pid;
  const browser = await type.connect(bs.wsEndpoint());
  const res = { engine, browser: browserName, version: browser.version(), steps: {}, fixtures: {}, errors: [] };
  const proxyStart = proxy.hits.length;
  const extFromPage = [];
  let page, cdp;
  const newPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    page = await context.newPage();
    page.on("pageerror", (e) => res.errors.push(`pageerror: ${String(e.message).slice(0, 300)}`));
    page.on("console", (m) => { if (m.type() === "error") res.errors.push(`console: ${m.text().slice(0, 300)}`); });
    page.on("request", (r) => { const u = r.url(); if (!u.startsWith(server.url) && !/^(data|blob|about):/.test(u)) extFromPage.push(u); });
    cdp = browserName === "chromium" ? await context.newCDPSession(page) : null;
    await page.goto(`${server.url}/bench/harness.html?engine=${engine}`);
    await page.waitForFunction(() => window.bench && window.bench.ready, null, { timeout: 30000 });
  };
  const ev = (fn, arg, what) => withTimeout(page.evaluate(fn, arg), STEP_TIMEOUT, what);
  const gc = async () => { if (cdp) await cdp.send("HeapProfiler.collectGarbage").catch(() => {}); await page.waitForTimeout(400); };
  const mem = sampler(pid, 50);
  try {
    // Cold load: fresh context, nothing cached (the server sends no-store).
    server.reset();
    await newPage();
    const baseline = mem.now();
    res.baselineMB = +baseline.toFixed(1);
    const t0 = Date.now();
    res.steps.init = await ev(() => window.bench.init(), null, "init");
    res.steps.init.wallMs = Date.now() - t0;
    res.probe = await page.evaluate(() => window.bench.probe());
    const cold = server.log.filter((l) => l.status === 200 && !/^\/(bench|engines|corpus|importmap|out\/fonts)/.test(l.path));
    res.coldLoad = { requests: cold.length, bytes: cold.reduce((s, l) => s + l.bytes, 0), files: cold.map((l) => l.path) };
    res.peakInitMB = +(mem.mark() - baseline).toFixed(1);
    if (!res.steps.init.ok) throw new Error(`init failed: ${res.steps.init.error}`);
    const formats = res.steps.init.info.formats;

    for (const fx of FIXTURES.filter((f) => formats.includes(extOf(f)))) {
      const r = (res.fixtures[fx.file] = {});
      const url = `/corpus/${fx.file}`;
      const before = readFileSync(join(ROOT, "corpus", fx.file));
      try {
        mem.mark();
        // no-op round trip
        r.open = await ev((a) => window.bench.open({ url: a.url }, a.ext), { url, ext: extOf(fx) }, `open ${fx.file}`);
        r.jsHeapMB = (await page.evaluate(() => window.bench.probe())).jsHeapMB;
        if (fx.rtl || ["simple-budget.xlsx", "business-memo.docx", "pitch-deck.pptx"].includes(fx.file)) {
          await page.locator("#stage").screenshot({ path: join(ROOT, `out/shots/${engine}-${browserName}-${fx.file}.png`) }).catch(() => {});
        }
        const noop = await ev(() => window.bench.save(), null, `save ${fx.file}`);
        await ev(() => window.bench.close(), null, "close");
        r.peakMB = +(mem.mark() - baseline).toFixed(1);
        r.noopSave = { ok: noop.ok, ms: noop.ms, bytes: noop.bytes, error: noop.error };
        if (noop.ok) {
          const after = Buffer.from(noop.b64, "base64");
          writeFileSync(join(ROOT, `out/saved/${engine}-${browserName}-noop-${fx.file}`), after);
          r.noop = slim(validateRoundTrip(before, after, fx.edit, { mode: "noop" }));
        }
        // edited round trip + second pass
        const o2 = await ev((a) => window.bench.open({ url: a.url }, a.ext), { url, ext: extOf(fx) }, `open2 ${fx.file}`);
        const ed = o2.ok ? await ev((s) => window.bench.edit(s), fx.edit, `edit ${fx.file}`) : o2;
        const sv = ed.ok ? await ev(() => window.bench.save(), null, `save edited ${fx.file}`) : ed;
        await ev(() => window.bench.close(), null, "close");
        r.editStep = { ok: ed.ok, ms: ed.ms, error: ed.error, result: ed.result ?? ed.warnings ?? ed.univerValue };
        if (sv.ok) {
          const after = Buffer.from(sv.b64, "base64");
          writeFileSync(join(ROOT, `out/saved/${engine}-${browserName}-edit-${fx.file}`), after);
          const o3 = await ev((a) => window.bench.open({ b64: a.b64 }, a.ext), { b64: sv.b64, ext: extOf(fx) }, `reopen ${fx.file}`);
          const sv2 = o3.ok ? await ev(() => window.bench.save(), null, `save2 ${fx.file}`) : o3;
          await ev(() => window.bench.close(), null, "close");
          r.edited = slim(validateRoundTrip(before, after, fx.edit, { mode: "edit", secondPass: sv2.ok ? Buffer.from(sv2.b64, "base64") : undefined }));
          if (!sv2.ok) r.edited.secondPass = { ok: false, error: sv2.error };
        } else r.edited = { pass: false, failures: [`save failed: ${sv.error}`] };
        r.peakEditMB = +(mem.mark() - baseline).toFixed(1);
      } catch (e) {
        r.crash = String(e.message || e).slice(0, 500);
        try { await page.context().close(); } catch {}
        await newPage();
        await ev(() => window.bench.init(), null, "re-init");
      }
    }

    // 5x open/close on the stress fixture of each format the engine supports.
    res.leak = {};
    for (const ext of formats) {
      const file = STRESS[ext];
      if (!FIXTURES.find((f) => f.file === file)) continue;
      const samples = [];
      try {
        for (let i = 0; i < 5; i++) {
          const o = await ev((a) => window.bench.open({ url: a.url }, a.ext), { url: `/corpus/${file}`, ext }, `leak open ${i}`);
          if (!o.ok) throw new Error(o.error);
          await ev(() => window.bench.close(), null, "leak close");
          await gc();
          samples.push({ mb: +mem.now().toFixed(1), jsHeapMB: (await page.evaluate(() => window.bench.probe())).jsHeapMB, openMs: o.ms });
        }
        res.leak[file] = { samples, growthMB: +(samples[4].mb - samples[0].mb).toFixed(1), jsHeapGrowthMB: samples[0].jsHeapMB != null ? +(samples[4].jsHeapMB - samples[0].jsHeapMB).toFixed(1) : null };
      } catch (e) {
        res.leak[file] = { samples, error: String(e.message || e).slice(0, 400) };
      }
    }
  } catch (e) {
    res.fatal = String(e.message || e).slice(0, 800);
  } finally {
    mem.stop();
    res.external = { proxy: proxy.hits.slice(proxyStart).map((h) => h.url), page: [...new Set(extFromPage)] };
    // what was served for this engine, with compression sizes, and whether any of it uses SharedArrayBuffer/Atomics.wait
    const served = [...new Set(server.log.filter((l) => l.status === 200 && !/^\/(bench|engines|corpus|importmap|out\/(fonts|saved|shots))/.test(l.path)).map((l) => l.path))];
    let raw = 0, gz = 0, br = 0, sab = [];
    for (const p of served) {
      const buf = readFileSync(join(ROOT, p));
      const s = sizes(buf);
      raw += s.raw; gz += s.gzip; br += s.brotli;
      if (/\.(m?js)$/.test(p) && /SharedArrayBuffer|Atomics\.wait\(/.test(buf.toString("latin1"))) sab.push(p);
    }
    res.payload = { files: served.length, rawBytes: raw, gzipBytes: gz, brotliBytes: br, usesSharedArrayBuffer: sab, largest: served.map((p) => [p, statSync(join(ROOT, p)).size]).sort((a, b) => b[1] - a[1]).slice(0, 6) };
    await browser.close().catch(() => {});
    await bs.close().catch(() => {});
  }
  return res;
}

function slim(v) {
  return { pass: v.pass, failures: v.failures, preservationPct: v.preservation?.pct, unexpectedlyChanged: v.preservation?.unexpectedlyChanged, recalculated: v.preservation?.recalculated, firstDiff: v.preservation?.firstDiff, allChanged: v.preservation?.allChanged, dropped: v.dropped, added: v.added, structure: v.structure, edit: v.edit && { ok: v.edit.ok, value: v.edit.detail?.value }, rtl: v.rtlMarkers, formulas: v.formulas, secondPass: v.secondPass };
}

// --------------------------------------------------------------------------------------------------------- main
const fonts = prepareFonts();
const univer = await bundleUniver().catch((e) => ({ error: String(e.message || e) }));
const server = await startServer({ root: ROOT });
const proxy = await startTrapProxy();
const results = { startedAt: new Date().toISOString(), node: process.version, host: { cpus: (await import("node:os")).cpus().length, memGB: +((await import("node:os")).totalmem() / 2 ** 30).toFixed(1) }, fonts, univerBundle: univer, engines: {} };
const pkgsOf = {
  "p10node-0.22": ["@p10node/office-engine"], "p10node-0.20": ["p10node-020"], ironcalc: ["@ironcalc/wasm-xlsx"],
  "univer-ironcalc": ["@univerjs/presets", "@univerjs/preset-sheets-core", "@ironcalc/wasm-xlsx"], "f-office": ["@f-office/core"],
  oxidocs: ["@oxidocs/wasm"], betteroffice: ["@betteroffice/xlsx", "@betteroffice/docx", "@betteroffice/pptx", "@betteroffice/fonts"],
};
for (const engine of ENGINES) {
  results.engines[engine] = { licenses: licenses(pkgsOf[engine] || []), runs: {} };
  for (const b of BROWSERS) {
    const t0 = Date.now();
    console.log(`>> ${engine} on ${b}`);
    results.engines[engine].runs[b] = await benchEngine(engine, b, { server, proxy });
    const r = results.engines[engine].runs[b];
    console.log(`   ${((Date.now() - t0) / 1000).toFixed(0)}s init=${r.steps.init?.ok ? r.steps.init.ms + "ms" : "FAIL"} fixtures=${Object.entries(r.fixtures).map(([f, x]) => `${f}:${x.crash ? "CRASH" : `${x.noop?.pass ? "N" : "n"}${x.edited?.pass ? "E" : "e"}`}`).join(" ")} ext=${r.external.proxy.length + r.external.page.length}${r.fatal ? " FATAL " + r.fatal.slice(0, 200) : ""}`);
    writeFileSync(OUT, JSON.stringify(results, null, 1));
  }
}
results.finishedAt = new Date().toISOString();
writeFileSync(OUT, JSON.stringify(results, null, 1));
await server.close();
proxy.close();
console.log(`wrote ${OUT}`);
