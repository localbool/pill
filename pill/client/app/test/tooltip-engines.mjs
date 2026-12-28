// What only a browser on a screen can say of the tooltip (kit/tooltip.ts, wiki design-system-and-ux/tooltips): when the
// browser's own tip comes, that it never comes beside Pill's, and whether hover reaches a disabled button in each engine.
// The host alone on a bare page, no hub. Chrome runs in a window (Xvfb), moved over by the system's own pointer, since its
// own tip is drawn by neither a headless browser nor a pointer sent over CDP; the screen is recorded, and each time is
// counted in frames from the one where the button's hover shows.
//
//   xvfb-run -s "-screen 0 800x600x24" node test/tooltip-engines.mjs      (needs xdotool, ffmpeg, playwright's chromium and webkit)

import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright-core";
import { build } from "vite";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FPS = 50;
const [W, H] = [800, 600];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = await build({ root: APP, configFile: false, logLevel: "error", build: { write: false, minify: false, lib: { entry: resolve(APP, "src/kit/tooltip.ts"), formats: ["iife"], name: "Tips" } } });
const js = [out].flat()[0].output.find((o) => o.type === "chunk").code;
const SVG = `<svg width="20" height="20"><rect width="20" height="20" fill="#888"/></svg>`;
const page_ = `<!doctype html><meta charset="utf-8"><style>
  :root{--u-tip:#000;--u-on-tip:#fff}
  body{margin:0;background:#fff;height:600px}
  #at{position:absolute;left:300px;top:260px;padding:10px;border:0;background:#fff;font:16px sans-serif}
  #at:hover{background:#f00}
  .u-tip{position:fixed;inset:auto;margin:0;border:0;padding:6px 10px;background:#000;color:#fff;transition:opacity 1ms}
</style><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}
const q = new URLSearchParams(location.search);
document.getElementById("root").innerHTML = '<button id="at" title="Words of the tip" ' + (q.has("off") ? "disabled" : "") + (q.has("said") ? ">Words of the tip" : q.has("text") ? ">Text" : ' aria-label="Icon">${SVG}') + '</button>';
window.heard = [];
for (const t of ["pointerover", "mouseover"]) document.addEventListener(t, (e) => heard.push(t + ":" + (e.target.id || e.target.tagName)), true);
if (!q.has("bare")) Tips.installTips();
</script>`;
const server = createServer((_, res) => res.setHeader("content-type", "text/html").end(page_));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = (q) => `http://127.0.0.1:${server.address().port}/?${q}`;
const said = {};

// ------------------------------------------------------------------ Chrome in a window
const chrome = await chromium.launch({ headless: false, args: ["--window-position=0,0", `--window-size=${W},${H}`, "--no-sandbox"] });
const tab = await (await chrome.newContext({ viewport: null })).newPage();
/** The first frame each part of the screen changes in, in ms from the button's hover. `parts`: `[left, top, width, height]`. */
async function record(q, ms) {
  execFileSync("xdotool", ["mousemove", "20", String(H - 20)]);
  await tab.goto(url(q));
  await sleep(900);
  const at = await tab.evaluate(() => { const r = document.getElementById("at").getBoundingClientRect(); return { x: Math.round(screenX + (outerWidth - innerWidth) / 2 + r.left), y: Math.round(screenY + outerHeight - innerHeight + r.top), w: Math.round(r.width), h: Math.round(r.height) }; });
  const ff = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-framerate", String(FPS), "-video_size", `${W}x${H}`, "-i", process.env.DISPLAY, "-t", String((ms + 900) / 1000), "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
  const chunks = [];
  ff.stdout.on("data", (c) => chunks.push(c));
  ff.stderr.on("data", (c) => process.stderr.write(c));
  const done = new Promise((r) => ff.on("close", r));
  await sleep(500);
  execFileSync("xdotool", ["mousemove", String(at.x + at.w - 4), String(at.y + at.h - 6)]);
  if (q.includes("press")) {
    // Pressed with a tip up, then moved a little, still on it: a press sends the tip away until the pointer leaves.
    await sleep(1200);
    execFileSync("xdotool", ["click", "1"]);
    for (let i = 1; i < 4 && !q.includes("still"); i++) {
      await sleep(200);
      execFileSync("xdotool", ["mousemove", String(at.x + at.w - 4 - i), String(at.y + at.h - 6)]);
    }
  }
  if (q.includes("slow")) {
    // Over it for a second, never still for long, and then at rest.
    for (let i = 1; i <= 10; i++) {
      await sleep(100);
      execFileSync("xdotool", ["mousemove", String(at.x + at.w - 4 - i), String(at.y + at.h - 6)]);
    }
  }
  await done;
  const all = Buffer.concat(chunks);
  const parts = { hover: [at.x + 2, at.y + 2, 6, 6], pill: [at.x - 60, at.y - 46, at.w + 120, 40], own: [at.x - 100, at.y + at.h + 8, at.w + 260, 60] };
  const first = {};
  const n = Math.floor(all.length / (W * H));
  for (const [k, [l, t, w, h]] of Object.entries(parts))
    for (let f = 1; f < n && first[k] === undefined; f++) {
      let diff = 0;
      for (let y = t; y < t + h; y++) for (let x = l; x < l + w; x++) if (Math.abs(all[f * W * H + y * W + x] - all[y * W + x]) > 24) diff++;
      if (diff > 12) first[k] = f;
    }
  const since = (k) => (first[k] === undefined ? null : Math.round(((first[k] - first.hover) * 1000) / FPS));
  return { hovered: first.hover !== undefined, pillTip: since("pill"), browserTip: since("own"), frames: n };
}
said.chrome = chrome.version();
for (const [name, q, ms] of [["no host, an icon", "bare", 2500], ["no host, a text", "bare&text", 2500], ["the host, an icon", "", 3000], ["the host, a text", "text", 3000], ["the host, words on the screen already", "said", 3000], ["the host, a disabled icon", "off", 3000], ["the host, an icon pressed at 1200", "press", 4500], ["the host, an icon pressed at 1200 and kept still on", "press&still", 4500], ["no host, a text moved over for 1000", "bare&text&slow", 4000], ["the host, a text moved over for 1000", "text&slow", 4000], ["the host, an icon moved over for 1000", "slow", 4000]]) {
  const runs = [];
  for (let i = 0; i < 5; i++) runs.push(await record(q, ms));
  said[name] = runs;
}
await chrome.close();

// ------------------------------------------------------------------ a disabled button, each engine
for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const b = await engine.launch();
  const p = await b.newPage({ viewport: { width: W, height: H } });
  for (const q of ["off", ""]) {
    await p.goto(url(q));
    await p.mouse.move(20, 500);
    // On the icon in the button, and on the button's own edge beside it.
    for (const [where, dx, dy] of [["icon", 20, 20], ["edge", 4, 4]]) {
      await p.mouse.move(20, 500);
      await sleep(600);
      await p.evaluate(() => (heard.length = 0));
      await p.mouse.move(300 + dx, 260 + dy);
      await sleep(800);
      said[`${name} ${b.version()}, ${q ? "disabled" : "enabled"}, on its ${where}`] = await p.evaluate(() => ({ tip: document.querySelector(".u-tip")?.matches(":popover-open") ? document.querySelector(".u-tip-w").textContent : null, heard: [...heard], title: document.getElementById("at").getAttribute("title") }));
    }
  }
  await b.close();
}
server.close();
console.log(JSON.stringify(said, null, 1));
