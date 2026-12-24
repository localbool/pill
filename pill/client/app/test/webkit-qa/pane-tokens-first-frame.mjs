// A thread pane is never drawn with the tokens of a width it no longer has, in Safari's engine too (waves/active
// #54717, m1 and m5). WebKit tells a ResizeObserver the size it saw when it gathered the step's changes; the thread's
// own observer runs before `watchPane`'s on a load straight onto a thread, and moves the pane's padding in between.
//
// test/fixtures/pane-tokens-first-frame, built with the app's own Vite around the real shell/viewport.ts, is resized
// across the width that puts a file beside the pane, and every frame drawn is read. Then the pane is changed and taken
// out in one task: `--pane-w` must keep its last width, not `0px`. Exit 1 on either.
//
//   node test/webkit-qa/pane-tokens-first-frame.mjs [--engine webkit|chromium] [--viewport <another viewport.ts>]
//
// `--viewport` builds the fixture around another copy of shell/viewport.ts (the one before a change): the control.

import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { build } from "vite";
import solid from "@solidjs/vite-plugin";

const J = JSON.stringify;
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const ENGINE = arg("engine", "webkit");
const OTHER = arg("viewport", "");
const VIEWPORT = resolve(import.meta.dirname, "../../src/shell/viewport.ts");
const FIXTURE = resolve(import.meta.dirname, "../fixtures/pane-tokens-first-frame");

const swap = { name: "another-viewport", enforce: "pre", load: (id) => (OTHER && id.split("?")[0] === VIEWPORT ? readFileSync(resolve(OTHER), "utf8") : null) };
const dist = mkdtempSync(join(tmpdir(), "pill-pane-tokens-"));
await build({ configFile: false, root: FIXTURE, logLevel: "error", plugins: [swap, solid()], build: { outDir: dist, emptyOutDir: true, minify: false } });
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const srv = createServer((q, s) => {
  const p = resolve(dist, q.url === "/" ? "index.html" : new URL(q.url, "http://127.0.0.1").pathname.slice(1));
  try {
    const body = readFileSync(p);
    s.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" });
    s.end(body);
  } catch {
    s.writeHead(404);
    s.end();
  }
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const { [ENGINE]: engine } = await import("playwright-core");
const browser = await engine.launch();
const bad = [];
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 } });
  await page.goto(`http://127.0.0.1:${srv.address().port}/`);
  await page.waitForFunction(() => !!globalThis.P);
  // 1000px of pane at rest: the file beside it. Under 900 it goes, over it comes back.
  for (const [what, col] of [["as loaded", null], ["narrowed to 800", 440], ["widened to 1000", 240], ["narrowed again", 440]]) {
    const frames = await page.evaluate(([n, c]) => P.drawn(n, c), [6, col]);
    const stale = frames.filter((f) => f.pw !== f.want);
    if (stale.length) bad.push(what);
    console.log(`${ENGINE} ${what}: ${stale.length ? `STALE in ${stale.length} of ${frames.length} frames ${J(stale)}` : "ok"} (ends ${J(frames.at(-1))})`);
  }
  const gone = await page.evaluate(() => P.gone());
  if (gone.after.css !== gone.before.css || gone.after.read !== gone.before.read) bad.push("taken out");
  console.log(`${ENGINE} taken out: ${J(gone)}`);
  console.log(`engine ${ENGINE} ${browser.version()}`);
} finally {
  await browser.close();
  srv.close();
  rmSync(dist, { recursive: true, force: true });
}
console.log(`PANE_TOKENS ${ENGINE}${OTHER ? " (another viewport.ts)" : ""}: ${bad.length ? `FAILED ${bad.join(", ")}` : "ok"}`);
process.exit(bad.length ? 1 : 0);
