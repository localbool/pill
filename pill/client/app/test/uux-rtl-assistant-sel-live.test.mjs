// The assistant's selects right to left, in a headless Chrome on the built stylesheets (#33097 mn1): its wiring
// select (`.awir`), its capabilities' compact one (`.acapl`) and a bare `.asel` keep their chevron inside the pill, at
// its end by the words' direction, and never over the words, whether a `dir` attribute or a CSS `direction` turns
// them (`[dir=rtl]` rules see only the first), under a mouse and under a finger (where `.sel-v` draws the words).
// Left to right is held too, as the probe's own control.
//
// It needs a headless Chrome (CHROME) and a build (dist/), so CI's browser-free run leaves it to `npm test`.
// UUX_RTL_SHOTS=<folder> also keeps a picture of each pointer's probe page (UI Quality Gate, layer 2).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromeAt } from "./browser.mjs";

const DIST = join(import.meta.dirname, "../dist/assets");
const skip = (!process.env.CHROME && "CHROME is not set") || (!existsSync(DIST) && "no build");
const SHOTS = process.env.UUX_RTL_SHOTS || null;

const WORDS = "Ask before every outside message";
/** Markup as Select.tsx draws it (`class="asel"` from the assistant's Sel), in the assistant's own frames. */
const sel = (id) =>
  `<span class="sel pd-sel asel" data-p="${id}"><select aria-label="${id}"><option selected>${WORDS}</option><option>Never</option></select><span class="sel-v" aria-hidden="true">${WORDS}</span><svg class="ic" viewBox="0 0 14 14"><path d="M3 5l4 4 4-4" fill="none" stroke="currentColor"/></svg></span>`;
const FRAMES = [
  { name: "wiring", html: `<div class="apd"><div class="awir awcmp"><div class="awirr">${sel("wiring")}</div></div></div>` },
  { name: "capability", html: `<div class="apd"><ul class="acapl"><li><div class="acn">Messages<span class="aq">Outside</span></div>${sel("capability")}</li></ul></div>` },
  { name: "bare", html: `<div>${sel("bare")}</div>` },
];
/** Left to right (the control), then right to left by a `dir` attribute and by CSS `direction` alone. */
const WAYS = { ltr: ``, attr: ` dir="rtl"`, css: ` style="direction:rtl"` };

const page = (sheets) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
${sheets.map((s) => `<link rel="stylesheet" href="${pathToFileURL(s)}">`).join("\n")}
<style>:root{--step:#e6e6e6;--panel:#fff;--line:#bbb;--text:#111;--text-2:#555;--u-text:#111}*,*::before,*::after{transition:none!important;animation:none!important}
body{margin:16px;background:#fff}section{width:340px;margin:0 0 12px;padding:8px;outline:1px dashed #ccc}</style>
</head><body>${Object.entries(WAYS)
  .map(([way, attr]) => FRAMES.map((f) => `<section data-way="${way}"${attr}>${f.html}</section>`).join(""))
  .join("")}
<script>
const coarse = matchMedia('(pointer:coarse)').matches;
const out = { coarse, sheets: [...document.styleSheets].filter((s) => s.href).length, probes: [] };
for (const s of document.querySelectorAll('section')) {
  const p = s.querySelector('[data-p]'), ic = p.querySelector(':scope > .ic'), sel = p.querySelector(':scope > select');
  // Where the words are drawn: \`.sel-v\` under a finger, the select's own content box under a mouse.
  const v = p.querySelector(':scope > .sel-v');
  const w = v.getClientRects().length ? v : sel, ws = getComputedStyle(w), wr = w.getBoundingClientRect();
  const from = wr.left + parseFloat(ws.borderLeftWidth) + parseFloat(ws.paddingLeft), to = wr.right - parseFloat(ws.borderRightWidth) - parseFloat(ws.paddingRight);
  const r = p.getBoundingClientRect(), ir = ic.getBoundingClientRect();
  out.probes.push({ way: s.dataset.way, frame: p.dataset.p, dir: getComputedStyle(p).direction, by: w === v ? 'sel-v' : 'select',
    pill: [r.left, r.right], ic: [ir.left, ir.right], words: [from, to] });
}
const pre = document.createElement('pre'); pre.id = 'out'; pre.textContent = JSON.stringify(out); document.body.append(pre);
</script></body></html>`;

/** What is wrong with one probe: its chevron outside its pill, over its words, or away from its end; none is []. */
function faults({ way, dir, pill: [pl, pr], ic: [il, ir], words: [wl, wr] }) {
  const bad = [];
  const rtl = way !== "ltr";
  if (dir !== (rtl ? "rtl" : "ltr")) bad.push(`direction ${dir}`);
  if (ir - il < 10) bad.push(`chevron ${il}..${ir} not drawn`);
  if (il < pl - 0.5 || ir > pr + 0.5) bad.push(`chevron ${il}..${ir} outside its pill ${pl}..${pr}`);
  if (il < wr - 0.5 && ir > wl + 0.5) bad.push(`chevron ${il}..${ir} over the words ${wl}..${wr}`);
  // At the pill's end by the way it reads, within its 32px: the right end left to right, the left end right to left.
  if (rtl ? il - pl > 14 : pr - ir > 14) bad.push(`chevron ${il}..${ir} not at the pill's ${rtl ? "left" : "right"} end ${pl}..${pr}`);
  return bad;
}

/** A headless Chrome on `url` over its debugging socket, a finger by touch emulation (as ask-figures.test.mjs: launch
 *  flags alone leave a headless shell's `pointer` fine): the probe's JSON and, asked, a picture. */
async function probe(chrome, dir, url, finger, shotTo) {
  const browser = spawn(chrome, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--allow-file-access-from-files", ...(process.env.PILL_CHROME_SANDBOX === "1" ? [] : ["--no-sandbox"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const wsUrl = await new Promise((res, rej) => {
      let text = "";
      browser.stderr.on("data", (d) => {
        text += d;
        const m = text.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) res(m[1]);
      });
      browser.on("exit", (c) => rej(new Error(`the browser stopped (${c}): ${text.slice(-800)}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error("debugging socket failed")))));
    let n = 0;
    const waiting = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      const w = m.id && waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      m.error ? w.rej(new Error(`${w.method}: ${m.error.message}`)) : w.res(m.result);
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const id = ++n;
        waiting.set(id, { res, rej, method });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId: sid } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setDeviceMetricsOverride", { width: 420, height: 1200, deviceScaleFactor: 2, mobile: false }, sid);
    if (finger) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sid);
    await send("Page.enable", {}, sid);
    await send("Page.navigate", { url }, sid);
    let out = null;
    for (let t = Date.now(); !out && Date.now() - t < 30_000; await new Promise((r) => setTimeout(r, 100))) {
      const { result } = await send("Runtime.evaluate", { expression: `document.getElementById('out')?.textContent ?? ''`, returnByValue: true }, sid);
      if (result.value) out = JSON.parse(result.value);
    }
    if (out && shotTo) {
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sid);
      writeFileSync(shotTo, Buffer.from(data, "base64"));
    }
    ws.close();
    return out;
  } finally {
    browser.kill("SIGKILL");
  }
}

for (const pointer of ["mouse", "finger"]) {
  test(`the assistant's selects under a ${pointer}: chevron at the pill's end, never over its words, by \`dir\` and by CSS \`direction\` (#33097)`, { skip }, async () => {
    const chrome = chromeAt();
    const sheets = readdirSync(DIST).filter((n) => n.endsWith(".css")).map((n) => join(DIST, n));
    const dir = mkdtempSync(join(tmpdir(), "pill-asel-rtl-"));
    try {
      const at = join(dir, "probe.html");
      writeFileSync(at, page(sheets));
      if (SHOTS) mkdirSync(SHOTS, { recursive: true });
      const out = await probe(chrome, dir, pathToFileURL(at).href, pointer === "finger", SHOTS && join(SHOTS, `asel-rtl-${pointer}.png`));
      assert.ok(out, "the probe page ran");
      assert.equal(out.sheets, sheets.length, "every built stylesheet loaded");
      assert.equal(out.coarse, pointer === "finger", `pointer:coarse is ${out.coarse}`);
      assert.equal(out.probes.length, FRAMES.length * Object.keys(WAYS).length);
      const round = (a) => a.map((n) => Math.round(n));
      for (const p of out.probes) console.log(`${pointer} ${p.frame} ${p.way} (${p.by}): pill ${round(p.pill)} chevron ${round(p.ic)} words ${round(p.words)}`);
      // Under a finger the words are \`.sel-v\`'s; under a mouse the select's own.
      for (const p of out.probes) assert.equal(p.by, pointer === "finger" ? "sel-v" : "select", `${p.frame} ${p.way}: words drawn by ${p.by}`);
      const bad = out.probes.flatMap((p) => faults(p).map((f) => `${p.frame} ${p.way}: ${f}`));
      if (SHOTS) console.log(`shot asel-rtl-${pointer}`);
      assert.deepEqual(bad, [], `chevrons:\n${bad.join("\n")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
