// A phone's thread held at its end while its last turn streams, in Safari's engine (itm_01MADGC702TKDTENNP4TVFYRE7).
// WebKit's two-pass container query layout clamps a query container's scroller upward while its content changes, and
// the follow (thread/follow.ts) reads that as the reader scrolling away: `stuck` goes false and Jump to latest shows,
// the turns stop following. The pane beside a sidebar stopped being a query container in c29b1523; a phone kept both
// its pane (`container-type:size`) and its frame (board9a's `.phn`, inline-size) as containers until this change.
//
// test/fixtures/phone-stream-clamp, built with the app's own Vite and Solid (the app's follow and long list, the real
// ones), is opened at a phone's sizes in each of three drawings: `base` (both containers, as before), `frame` (the
// frame alone, the pane as c29b1523 left it) and `head` (neither: both keep their containment). Each is scrolled up by
// the wheel, scrolled back to its end (held again), then streamed into: eight lines on its last turn and a clock's
// label changed above. `head` must end held at its end in every size (exit 1 otherwise). `base` reproducing the clamp
// in at least one size is told as SENSITIVE (the check can see the bug), and is asserted on the control alone: WebKit
// with the app's pinned playwright-core (`--engine webkit --pw app`, the defaults) exits 1 if `base` held in every
// size, so a bump of the pinned WebKit never quietly turns the control off. Elsewhere it is told only: Chromium holds
// in every drawing, and a newer WebKit (`--pw dir`, 27.2 held on `base`) need not reproduce it.
//
//   node test/webkit-qa/phone-stream-clamp.mjs [--engine webkit|chromium] [--pw app|dir] [--out <file.json>]

import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
// `--pw app` (the default): the app's own pinned playwright-core and its WebKit, as the bisect ran; `--pw dir`:
// PLAYWRIGHT_DIR's playwright (another WebKit release).
const PW = arg("pw", "app");
// The control: the pinned WebKit must still let go on `base`, or the check could not see the bug it guards.
const REQUIRE_SENSITIVE = ENGINE === "webkit" && PW === "app";
const OUT = arg("out", "");
const FIXTURE = resolve(import.meta.dirname, "../fixtures/phone-stream-clamp");
const SIZES = [
  // The bisect's own frame and size (a column beside the pane, job_01MADG5ADF7PY1XMP0V6TVPABY): the control.
  { id: "bisect-1194", width: 1194, height: 834, aside: true },
  { id: "phone", width: 390, height: 844 },
  { id: "phone-land", width: 844, height: 390 },
  { id: "phone-max", width: 430, height: 932 },
];
const DRAWINGS = ["base", "frame", "head"];

const dist = mkdtempSync(join(tmpdir(), "pill-phone-clamp-"));
await build({ configFile: false, root: FIXTURE, logLevel: "error", plugins: [solid()], build: { outDir: dist, emptyOutDir: true, minify: false } });
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const srv = createServer((q, s) => {
  const u = new URL(q.url, "http://127.0.0.1");
  const p = resolve(dist, u.pathname === "/" ? "index.html" : u.pathname.slice(1));
  try {
    s.writeHead(200, { "content-type": MIME[extname(p)] || "application/octet-stream" });
    s.end(readFileSync(p));
  } catch {
    s.writeHead(404);
    s.end();
  }
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const port = srv.address().port;
const pw = PW === "app" ? await import("playwright-core") : createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"))("playwright");
const browser = await pw[ENGINE].launch();
const version = browser.version();
const results = [];
try {
  for (const size of SIZES) {
    for (const cq of DRAWINGS) {
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height } });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}/?n=4&cq=${cq}${size.aside ? "&aside=1" : ""}`);
      await page.waitForTimeout(300);
      await page.mouse.move(size.width / 2, size.height / 2);
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, -62);
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(300);
      const up = await page.evaluate(() => P.st());
      for (let i = 0; i < 14; i++) {
        await page.mouse.wheel(0, 62);
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(250);
      const held = await page.evaluate(() => P.st());
      // Every frame of the stream: whether the follow let go (read without a layout, so the reading forces none).
      await page.evaluate(() => {
        const w = (window.__w = { unstuck: 0, frames: 0, on: true });
        const tick = () => {
          if (!w.on) return;
          w.frames++;
          if (!P.stuck()) w.unstuck++;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      for (let k = 0; k < 8; k++) {
        await page.evaluate((i) => {
          P.tok(`s${i}`);
          if (i === 4) P.age(1, "1 min");
        }, k);
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(250);
      const frames = await page.evaluate(() => ((window.__w.on = false), { unstuck: window.__w.unstuck, frames: window.__w.frames }));
      const end = await page.evaluate(() => P.st());
      const ok = held.stuck && held.gap <= 1 && end.stuck && end.gap <= 1 && !end.away && frames.unstuck === 0;
      results.push({ size: size.id, cq, ok, up, held, end, frames });
      console.log(`${ENGINE} ${size.id.padEnd(10)} cq=${cq.padEnd(5)} ${ok ? "HELD   " : "LET GO "} ${J({ held: { gap: held.gap, stuck: held.stuck }, end, frames })}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  srv.close();
  rmSync(dist, { recursive: true, force: true });
}
if (OUT) writeFileSync(OUT, J({ engine: ENGINE, version, results }, null, 1));
const head = results.filter((r) => r.cq === "head");
const sensitive = results.some((r) => r.cq === "base" && !r.ok);
const phoneBase = results.filter((r) => r.cq === "base" && !r.ok && r.size.startsWith("phone")).map((r) => r.size);
console.log(`engine ${ENGINE} ${version}`);
console.log(`SENSITIVE ${ENGINE}: ${sensitive ? "yes" : "no"} (the base's drawing let go in ${results.filter((r) => r.cq === "base" && !r.ok).length} of ${SIZES.length} sizes, phones: ${phoneBase.join(",") || "none"}; the frame alone in ${results.filter((r) => r.cq === "frame" && !r.ok).length})`);
const bad = head.filter((r) => !r.ok);
console.log(`PHONE_STREAM_CLAMP ${ENGINE}: head held in ${head.length - bad.length} of ${head.length} sizes`);
const blind = REQUIRE_SENSITIVE && !sensitive;
if (blind)
  console.log(`CONTROL LOST ${ENGINE} ${version} (--pw ${PW}): the app-pinned WebKit no longer reproduces the clamp on \`base\` in any size, so this check can no longer see the bug; was the pinned playwright-core's WebKit bumped? Rework the fixture's \`base\` drawing until it lets go again`);
process.exit(bad.length || blind ? 1 : 0);
