#!/usr/bin/env node
// The web app's boot gate: a built `app-dist` (client/app/dist, or one unpacked from app-dist.tar.gz) booted for real in
// headless Chrome before it is packed into a release, so a production bundle that stops as it loads (a module that
// throws while it evaluates, a `const` read before it is set in an import cycle: `TypeError: Ohe is not a function`,
// 0.1.1-redpill.41's near miss) never reaches releases.pill.dev. pill-redpill-release's build_script runs it after
// `npm run build`; a failure stops the build, so nothing is packed.
//
//   CHROME=<headless chrome> node pill/scripts/app-boot-gate.mjs --dist <dir> [--json <file>]
//     [--timeout-ms 60000] [--settle-ms 3000] [--watchdog-ms N] [--playwright-from <folder with node_modules/playwright-core>]
//
// The dist is served on 127.0.0.1 alone, as a hub serves it: its files, and the app's index.html for any path with no
// file extension (a route); a missing file with one (a chunk, a stylesheet) is a 404, and so a failure. `/pill.json`
// names a stand-in hub at the same address with a token of its own, so the app starts as a paired screen does and draws
// the whole app (not the sign-in page); the stand-in takes the WebSocket and holds it open, answering nothing, so no
// network error is logged either. `__PILL_TEST__` is set before the page loads, so the app puts up `window.__pill`
// right after its first draw (main.tsx `debugHooks`), as every browser test reads it.
//
// It passes when, in each viewport (Desktop 1440x900 with a mouse, Phone 390x844 with touch), within --timeout-ms:
//   - the page loaded (`load`) and `window.__pill` is there (the app drew);
//   - the boot loader index.html shows ("Connecting…", `#root > .boot`) is gone (`connecting === false`);
// and, through the page's network going quiet (`networkidle`, bounded) and a further --settle-ms after that, the page
// had no uncaught error (`pageerror`), no `console.error`, no request of its own that failed or answered 400 or more,
// no `vite:preloadError` (a lazy chunk that would not load or threw as it evaluated: under the tests App.tsx loads
// every screen's chunk as it starts and swallows a failure; main.tsx never cancels the event, so the import still fails
// for whoever asked; for one that did not load it reloads the page once, silently, if the page's own `/healthz` answers,
// as it does here; one that threw it leaves, saying it in the console; the gate logs each as a console.error), and was never
// loaded a second time (a reload, main.tsx's or any other). Then every chunk the page's own module graph reaches only
// through a dynamic `import()` (a screen, a viewer, a language: the ones a person opens on demand, which the boot itself
// never evaluates; never a worker's script, nor a chunk only a worker imports, which run in a worker and never in the
// page) is imported in the page, and none may throw as it evaluates (a TDZ in an import cycle) or fail to load. A sweep
// that does not finish names the chunk it was on. A page that stops answering (a renderer stuck in a loop) fails too:
// every read of it is bounded, and a watchdog (--watchdog-ms, by default the sum of every bound) kills Chrome and fails
// the run whatever is still waiting.
//
// All of it runs with `Object.prototype` frozen in every document before its first script, as the desktop app's web view
// has it (`"freezePrototype": true` in pill/desktop/tauri.conf.json). A plain assignment to a name it holds
// (`o.constructor = …`) throws there, so a build that makes one as it loads fails.
//
// Prints one line per viewport and a verdict; --json writes the same as JSON. Exit 0: booted; 1: did not boot (or
// the watchdog fired); 2: could not check (usage, no dist, no Chrome).

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const USAGE = "usage: CHROME=<headless chrome> node pill/scripts/app-boot-gate.mjs --dist <dir> [--json <file>] [--timeout-ms N] [--settle-ms N] [--watchdog-ms N] [--chrome <path>] [--playwright-from <dir>]";

/** How long a read of the page (the last look, a context or Chrome closing) may take before it is a page that stopped answering. */
export const READ_MS = 10_000;
/** How long the gate waits for the page's network to go quiet (the screens' chunks loaded), at most. */
export const IDLE_MS = 15_000;
/** How long the chunks reached only through `import()` have, after the settle, to show an error they raise later. */
export const SWEEP_SETTLE_MS = 500;
/** How long a sweep that ran out of time has to say how far it got (a page that answers says so at once). */
export const SWEEP_READ_MS = 2_000;

/** Viewports the app is booted in: the desktop frame and the phone's (the Dock), each in a fresh profile. */
export const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

/** The flags read: `--dist` required, the rest defaulted. Throws a usage error (exit 2). */
export function parseArgs(argv, env = process.env) {
  const o = { dist: "", json: "", timeoutMs: 60000, settleMs: 3000, watchdogMs: 0, chrome: env.CHROME ?? "", playwrightFrom: resolve(here, "../client/app") };
  const num = (flag, v) => {
    if (!/^[0-9]+$/.test(v ?? "")) throw new UsageError(`${flag} takes a whole number of milliseconds, not ${v ?? "nothing"}`);
    return Number(v);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    const value = () => {
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
      i++;
      return v;
    };
    if (a === "--dist") o.dist = value();
    else if (a === "--json") o.json = value();
    else if (a === "--timeout-ms") o.timeoutMs = num(a, value());
    else if (a === "--settle-ms") o.settleMs = num(a, value());
    else if (a === "--watchdog-ms") o.watchdogMs = num(a, value());
    else if (a === "--chrome") o.chrome = value();
    else if (a === "--playwright-from") o.playwrightFrom = value();
    else if (a === "-h" || a === "--help") throw new UsageError("", 0);
    else throw new UsageError(`unknown argument ${a}`);
  }
  if (!o.dist) throw new UsageError("--dist <dir> is required");
  if (!o.watchdogMs) o.watchdogMs = watchdogOf(o);
  return o;
}

/**
 * The whole run's budget when none is given: Chrome starting, then per viewport every bound a boot can take (`goto`'s,
 * the wait for the draw's and the on-demand chunks' import --timeout-ms each, the quiet network's, the settles, and the
 * bounded reads and closes), and a minute over. Past it the page is stuck in a way no bound caught, and the run fails.
 */
export function watchdogOf({ timeoutMs, settleMs }) {
  return 60_000 + VIEWPORTS.length * (3 * timeoutMs + Math.min(timeoutMs, IDLE_MS) + settleMs + SWEEP_SETTLE_MS + SWEEP_READ_MS + 2 * READ_MS) + 2 * READ_MS;
}

/** `p`, or `fallback()` if it has not settled within `ms` (its own outcome then ignored). */
export function within(p, ms, fallback) {
  let timer;
  const late = new Promise((done) => {
    timer = setTimeout(() => done(fallback()), ms);
  });
  return Promise.race([Promise.resolve(p), late]).finally(() => clearTimeout(timer));
}

export class UsageError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

/** A dynamic `import()` of a literal script path, as Vite leaves one in a chunk (`import("./Board-abc.js")`). */
const DYNAMIC_IMPORT = /\bimport\(\s*(["'`])([^"'`$\s]+?\.m?js)\1\s*\)/g;
/** A static import or re-export of a literal script path (`import{a as b}from"./x.js"`, `import"./x.js"`, `export*from"./x.js"`). */
const STATIC_IMPORT = /\b(?:from|import)\s*(["'])([^"'\s]+?\.m?js)\1/g;
/** The page's module entries in index.html: `<script type="module" src>` and `<link rel="modulepreload" href>`. */
const TAG = /<(script|link)\b([^>]*)>/gi;
const attr = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs)?.slice(1).find((v) => v !== undefined);

/** `spec`, a literal import specifier in the dist file at path `from`, as a script's path on the dist's own origin; "" if it is not one. */
function localScript(base, spec, from) {
  if (!spec.startsWith("./") && !spec.startsWith("../") && !spec.startsWith("/")) return "";
  const path = new URL(spec, `http://x${from}`).pathname;
  const file = resolve(base, `.${path}`);
  return (file === base || file.startsWith(base + sep)) && /\.m?js$/.test(path) ? path : "";
}
/** Whether a path on the dist's origin is a file in it. */
const onDisk = (base, path) => {
  const file = resolve(base, `.${path}`);
  return existsSync(file) && statSync(file).isFile();
};

/**
 * Every chunk the built app's page reaches through a dynamic `import()`: its module graph walked from index.html's
 * module scripts (and modulepreloads), each file read for literal specifiers, static and dynamic, made paths on the
 * dist's own origin (`/assets/Board-abc.js`). An `import()` of a file that is not there is kept (the sweep's 404 to
 * find: the boot never asks for it), though only files there are walked. A worker's script is named by
 * `new Worker(new URL(...))`, never by an import, so neither it nor a chunk only it imports (which runs in a worker,
 * where `importScripts` and `self.onmessage` mean something) is ever walked into, or swept in the page.
 */
export function lazyChunks(dist) {
  const base = realpathSync(dist);
  const queue = [];
  for (const m of readFileSync(join(base, "index.html"), "utf8").matchAll(TAG)) {
    const [, tag, attrs] = m;
    const src = tag.toLowerCase() === "script" ? (attr(attrs, "type") === "module" ? attr(attrs, "src") : undefined) : attr(attrs, "rel") === "modulepreload" ? attr(attrs, "href") : undefined;
    const path = src ? localScript(base, src, "/") : "";
    // An entry that is not there is the boot's own 404.
    if (path && onDisk(base, path)) queue.push(path);
  }
  const seen = new Set(queue);
  const found = new Set();
  while (queue.length) {
    const from = queue.shift();
    const text = readFileSync(resolve(base, `.${from}`), "utf8");
    for (const [re, lazy] of [[STATIC_IMPORT, false], [DYNAMIC_IMPORT, true]]) {
      for (const m of text.matchAll(re)) {
        const path = localScript(base, m[2], from);
        if (!path) continue;
        if (lazy) found.add(path);
        if (!seen.has(path)) {
          seen.add(path);
          if (onDisk(base, path)) queue.push(path);
        }
      }
    }
  }
  return [...found].sort();
}

/**
 * Every literal `import()` target in the dist's `assets/*.js` (and `.mjs`), read flat, whatever reaches the file (a
 * worker's chunks too). A floor for lazyChunks: a build whose static imports the walk no longer follows still finds
 * the `import()`s nearest the entry, so lazyChunks alone would not say it went blind to the rest; this count does.
 */
export function importTargets(dist) {
  const base = realpathSync(dist);
  const assets = join(base, "assets");
  if (!existsSync(assets)) return [];
  const found = new Set();
  for (const e of readdirSync(assets, { withFileTypes: true })) {
    if (!e.isFile() || !/\.m?js$/.test(e.name)) continue;
    for (const m of readFileSync(join(assets, e.name), "utf8").matchAll(DYNAMIC_IMPORT)) {
      const path = localScript(base, m[2], `/assets/${e.name}`);
      if (path) found.add(path);
    }
  }
  return [...found].sort();
}

/** The WebSocket handshake's accept key (RFC 6455). */
const acceptKey = (key) => createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");

/**
 * Serves `root` on 127.0.0.1 (a free port): its files, index.html for a route, `/pill.json` naming a stand-in hub here,
 * whose WebSocket is taken and held open. Resolves to `{ origin, close }`.
 */
export function serveDist(root) {
  const base = realpathSync(root);
  const index = readFileSync(join(base, "index.html"));
  const sockets = new Set();
  const server = createServer((req, res) => {
    let path;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return void res.writeHead(400).end();
    }
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (path === "/pill.json") {
      const { port } = server.address();
      return void res.writeHead(200, { ...headers, "content-type": "application/json" }).end(JSON.stringify({ url: `http://127.0.0.1:${port}/`, token: "app-boot-gate" }));
    }
    const file = resolve(base, `.${path}`);
    // Never a file outside the dist (`..`, a symlink out of it).
    let real = "";
    try {
      real = realpathSync(file);
    } catch {}
    if (real && (real === base || real.startsWith(base + sep)) && statSync(real).isFile()) {
      return void res.writeHead(200, { ...headers, "content-type": TYPES[extname(real).toLowerCase()] ?? "application/octet-stream" }).end(readFileSync(real));
    }
    // A route (no extension) is the app; a file that is not there is not found.
    if (extname(path) === "") return void res.writeHead(200, { ...headers, "content-type": TYPES[".html"] }).end(index);
    res.writeHead(404, { ...headers, "content-type": "text/plain" }).end("not found");
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  // The stand-in hub: the line is taken and held, nothing said on it; whatever the app sends is read and dropped.
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || (req.headers.upgrade ?? "").toLowerCase() !== "websocket") return void socket.destroy();
    const proto = String(req.headers["sec-websocket-protocol"] ?? "").split(",")[0].trim();
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(key)}`, ...(proto ? [`Sec-WebSocket-Protocol: ${proto}`] : []), "", ""].join("\r\n"));
    socket.on("data", () => {});
    socket.on("error", () => {});
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      ok({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

/** playwright-core, the app's own pinned devDependency (it downloads no browser): from `from`'s node_modules. */
export function loadPlaywright(from) {
  try {
    return createRequire(join(resolve(from), "package.json"))("playwright-core");
  } catch (e) {
    throw new UsageError(`no playwright-core under ${from} (run \`npm --prefix pill/client/app ci\`, or pass --playwright-from): ${e instanceof Error ? e.message : e}`);
  }
}

/** One viewport's boot: what the page said and whether it drew. Never throws for the app's own faults. */
export async function bootOnce(browser, origin, vp, { timeoutMs, settleMs, lazy = [] }) {
  const r = { viewport: vp.name, pill: false, connecting: true, root: "", pageErrors: [], consoleErrors: [], failedRequests: [], loads: [], timedOut: false, networkIdle: false, unresponsive: false, onDemand: [], chunkErrors: [] };
  const requested = new Set();
  const context = await browser.newContext({ viewport: vp.viewport, deviceScaleFactor: vp.deviceScaleFactor, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
  try {
    // Before any of the page's own scripts, in every document it loads: the prototype frozen as the desktop app's web
    // view freezes it, the tests' hooks, and a lazy chunk that would not load or threw as it evaluated (Vite's
    // `__vitePreload` says so as `vite:preloadError`; main.tsx meets the first with a silent reload and only says the
    // second in the console, and App.tsx's screen preloading swallows both) said as a console.error, so it fails the gate.
    await context.addInitScript(() => {
      Object.freeze(Object.prototype);
      globalThis.__PILL_TEST__ = true;
      addEventListener("vite:preloadError", (e) => {
        const p = e.payload;
        console.error(`vite:preloadError: ${p instanceof Error ? `${p.name}: ${p.message}` : String(p)}`);
      });
    });
    const page = await context.newPage();
    const own = (url) => url === origin || url.startsWith(`${origin}/`);
    // Each document the page loads (a navigation request of its own frame, never a same-document history change): one
    // is the gate's; a second is a reload, which a healthy boot never does (main.tsx's after a chunk failed, or any).
    page.on("request", (q) => {
      try {
        if (q.isNavigationRequest() && q.frame() === page.mainFrame()) r.loads.push(q.url().startsWith(origin) ? q.url().slice(origin.length) || "/" : q.url());
        if (own(q.url())) requested.add(new URL(q.url()).pathname);
      } catch {}
    });
    page.on("pageerror", (e) => r.pageErrors.push(`${e.name ?? "Error"}: ${e.message}${e.stack ? `\n${String(e.stack).split("\n").slice(1, 4).join("\n")}` : ""}`));
    page.on("console", (m) => {
      if (m.type() === "error") r.consoleErrors.push(`${m.text()}${m.location()?.url ? ` (${m.location().url}:${m.location().lineNumber})` : ""}`);
    });
    page.on("requestfailed", (q) => {
      if (own(q.url())) r.failedRequests.push(`${q.method()} ${q.url().slice(origin.length)}: ${q.failure()?.errorText ?? "failed"}`);
    });
    page.on("response", (s) => {
      if (own(s.url()) && s.status() >= 400) r.failedRequests.push(`${s.request().method()} ${s.url().slice(origin.length)}: ${s.status()}`);
    });
    try {
      await page.goto(`${origin}/`, { waitUntil: "load", timeout: timeoutMs });
      await page.waitForFunction(() => !!window.__pill && !document.querySelector("#root > .boot"), null, { timeout: timeoutMs, polling: 100 });
    } catch {
      r.timedOut = true;
    }
    if (!r.timedOut) {
      // The screens' chunks (App.tsx loads them all as it starts, under the tests) come before the settle is counted.
      r.networkIdle = await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, IDLE_MS) }).then(
        () => true,
        () => false,
      );
      await page.waitForTimeout(settleMs);
      // The chunks only `import()` reaches, each imported in the page (one already evaluated is not evaluated again):
      // one that throws as it evaluates, or will not load, fails the gate though the boot never met it.
      if (lazy.length) {
        r.onDemand = lazy.filter((p) => !requested.has(p));
        // Its progress kept in the page (`__gateSweep`), so a sweep that runs out of time still says what it found and
        // which chunk it was on.
        const late = () =>
          within(
            page.evaluate(() => globalThis.__gateSweep ?? null),
            SWEEP_READ_MS,
            () => undefined,
          )
            .catch(() => undefined)
            .then((s) => {
              const head = `(the chunks reached through import() were not all imported within ${timeoutMs} ms`;
              if (s === undefined) {
                r.unresponsive = true;
                return [`${head}; the page stopped answering, so which chunk it was on is not known)`];
              }
              return [...(s?.errors ?? []), `${head}: ${s?.at || "(none started)"} was still importing)`];
            });
        r.chunkErrors = await within(
          page.evaluate(async (urls) => {
            const sweep = (globalThis.__gateSweep = { at: "", errors: [] });
            for (const u of urls) {
              sweep.at = new URL(u).pathname;
              try {
                await import(u);
              } catch (e) {
                sweep.errors.push(`${sweep.at}: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
              }
            }
            sweep.at = "";
            return sweep.errors;
          }, lazy.map((p) => `${origin}${p}`)),
          timeoutMs,
          late,
        ).catch((e) => [`(the chunks reached through import() could not be imported: ${e instanceof Error ? e.message.split("\n")[0] : e})`]);
        await page.waitForTimeout(SWEEP_SETTLE_MS);
      }
    }
    const stuck = () => {
      r.unresponsive = true;
      return { pill: false, connecting: true, root: `(the page did not answer within ${READ_MS} ms)` };
    };
    const seen = await within(
      page.evaluate(() => ({ pill: !!window.__pill, connecting: !!document.querySelector("#root > .boot"), root: (document.querySelector("#root")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160) })),
      READ_MS,
      stuck,
    ).catch((e) => ({ pill: false, connecting: true, root: `(the page could not be read: ${e instanceof Error ? e.message : e})` }));
    Object.assign(r, seen);
  } finally {
    await within(context.close(), READ_MS, () => undefined).catch(() => {});
  }
  return r;
}

/** Why a viewport's boot fails the gate: an empty list when it passes. */
export function problemsOf(r) {
  const p = [];
  if (!r.pill) p.push("no window.__pill: the app never drew");
  if (r.connecting) p.push("the boot loader (Connecting…) is still up");
  if (r.pageErrors.length) p.push(`${r.pageErrors.length} uncaught error(s)`);
  if (r.consoleErrors.length) p.push(`${r.consoleErrors.length} console error(s)`);
  if (r.failedRequests.length) p.push(`${r.failedRequests.length} failed request(s)`);
  if (r.timedOut) p.push("it did not load and draw within --timeout-ms");
  if (r.unresponsive) p.push("the page stopped answering");
  if (r.loads.length > 1) p.push(`the page loaded ${r.loads.length - 1} more time(s) (a reload)`);
  if (r.chunkErrors?.length) p.push(`${r.chunkErrors.length} chunk(s) reached through import() threw or would not load`);
  return p;
}

/** Chrome, and all it started, killed outright (SIGKILL to its process group; the browser alone where that fails). */
export function killChrome(server) {
  const child = server?.process?.();
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export async function main(argv = process.argv.slice(2)) {
  let o;
  try {
    o = parseArgs(argv);
    const dist = resolve(o.dist);
    if (!existsSync(join(dist, "index.html"))) throw new UsageError(`--dist ${o.dist} has no index.html`);
    if (!o.chrome) throw new UsageError("no Chrome: set CHROME (or --chrome) to a headless Chrome; `sh pill/client/sync/bench/chrome.sh` prints one");
    if (!existsSync(o.chrome)) throw new UsageError(`CHROME ${o.chrome} is not there`);
    o.dist = dist;
    o.lazy = lazyChunks(dist);
    o.importTargets = importTargets(dist).length;
  } catch (e) {
    if (e instanceof UsageError) {
      if (e.message) console.error(`app-boot-gate: ${e.message}`);
      console.error(USAGE);
      return e.code;
    }
    throw e;
  }
  let pw;
  try {
    pw = loadPlaywright(o.playwrightFrom);
  } catch (e) {
    console.error(`app-boot-gate: ${e.message}`);
    return 2;
  }
  const served = await serveDist(o.dist);
  let server;
  let browser;
  const results = [];
  // The watchdog: past the whole run's budget, Chrome is killed (its process group: the browser and every renderer)
  // and the run fails, whatever is still waiting on it. Never holds the process open itself.
  // Chrome's pid is said: it leads its own process group (Playwright starts it detached), which killChrome ends, so
  // whoever checks that nothing is left looks at that group alone, never at another Chrome on the same box.
  const watchdog = setTimeout(() => {
    const pid = server?.process?.()?.pid ?? null;
    console.log(`app-boot-gate: FAIL: ${o.dist} did not finish booting within the watchdog's ${o.watchdogMs} ms (a page that stopped answering?): ${pid ? `Chrome (pid ${pid}, its process group) killed` : "Chrome had not started, so there was none to kill"}; it must not ship`);
    if (o.json) {
      try {
        writeFileSync(o.json, `${JSON.stringify({ ok: false, dist: o.dist, watchdog: true, chromePid: pid, results }, null, 2)}\n`);
      } catch {}
    }
    killChrome(server);
    process.exit(1);
  }, o.watchdogMs);
  watchdog.unref();
  try {
    try {
      // A server of its own (not `launch`), so the watchdog has Chrome's process to kill.
      server = await pw.chromium.launchServer({ executablePath: resolve(o.chrome), args: ["--no-sandbox"] });
      browser = await pw.chromium.connect(server.wsEndpoint());
    } catch (e) {
      console.error(`app-boot-gate: Chrome would not start (${o.chrome}): ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      killChrome(server);
      return 2;
    }
    for (const vp of VIEWPORTS) results.push(await bootOnce(browser, served.origin, vp, o));
  } finally {
    await within(browser?.close(), READ_MS, () => undefined).catch(() => {});
    await within(server?.close(), READ_MS, () => killChrome(server)).catch(() => killChrome(server));
    await served.close();
    clearTimeout(watchdog);
  }
  let ok = true;
  for (const r of results) {
    const p = problemsOf(r);
    ok &&= p.length === 0;
    console.log(`app-boot-gate: ${r.viewport}: ${p.length ? `FAIL (${p.join("; ")})` : "PASS"} · __pill=${r.pill} · connecting=${r.connecting} · pageErrors=${r.pageErrors.length} · consoleErrors=${r.consoleErrors.length} · failedRequests=${r.failedRequests.length} · loads=${r.loads.length} · networkIdle=${r.networkIdle} · lazyChunks=${o.lazy.length} · onDemand=${r.onDemand.length} · chunkErrors=${r.chunkErrors.length} · importTargets=${o.importTargets}`);
    if (r.loads.length > 1) console.log(`  loads: ${r.loads.join(" → ")}`);
    for (const e of r.pageErrors) console.log(`  pageerror: ${e}`);
    for (const e of r.consoleErrors) console.log(`  console.error: ${e}`);
    for (const e of r.failedRequests) console.log(`  request: ${e}`);
    for (const e of r.chunkErrors) console.log(`  chunk: ${e}`);
    if (p.length && r.root) console.log(`  #root says: ${r.root}`);
  }
  console.log(ok ? `app-boot-gate: PASS: ${o.dist} booted in ${results.map((r) => r.viewport).join(" and ")}` : `app-boot-gate: FAIL: ${o.dist} does not boot; it must not ship`);
  if (o.json) writeFileSync(o.json, `${JSON.stringify({ ok, dist: o.dist, lazyChunks: o.lazy, importTargets: o.importTargets, results }, null, 2)}\n`);
  return ok ? 0 : 1;
}

// Run as a program (not imported): node names the entry by its real path in import.meta.url but leaves argv[1] as
// typed, so a symlinked path is resolved before the two are compared (else it would check nothing and exit 0).
const realArgv1 = () => {
  try {
    return realpathSync(process.argv[1]);
  } catch {
    return resolve(process.argv[1]);
  }
};
if (process.argv[1] && realArgv1() === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`app-boot-gate: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
      process.exit(2);
    },
  );
}
