// Pictures for HC-3A's visual check (long-thread open and scroll, streaming words, the Pill Pal stills): the same long
// thread (a short message and a reply with code and a table, turn after turn), at its end and scrolled up, drawn by two
// builds of the app (`--base <dist>` and `--cand <dist>`) at the desktop (1440x900, a mouse) and a phone (390x844, a
// finger), each in Ink and Paper. Each pair is compared pixel by pixel in the page (the share of pixels that differ by
// more than a little); the candidate's pictures are written to <folder>. Not a test.
// CHROME=… node test/hc3a-shots.mjs <folder> --base <dist> --cand <dist> [--entries 160]

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const out = resolve(process.argv[2] ?? "shots");
const DISTS = { base: resolve(arg("base", "dist")), cand: resolve(arg("cand", "dist")) };
const ENTRIES = Number(arg("entries", "160"));
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const MSGS = `document.querySelector('.th .msgs')`;
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["phone", 390, 844, true],
];
// Time labels and anything still moving are hidden: only what this wave could change is compared.
const STILL = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important} time,.ts,[data-ts],.tm{visibility:hidden!important}`;

const shots = {};
for (const [which, dist] of Object.entries(DISTS)) {
  for (const [view, width, height, finger] of VIEWS) {
    const app = await openApp({ long: 1, entries: ENTRIES, width, height, dist, webgl: true, hover: !finger, scale: 1 });
    try {
      const id = app.world.long[0];
      for (let i = 0; ; i++) {
        const t = rows(app.hub, "thread").find((x) => x.id === id);
        if (t && Number(t.last_seq ?? 0) > ENTRIES && !t.turn && t.state !== "running") break;
        if (i > 400) throw new Error("the long history was not told in time");
        await sleep(500);
      }
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const mode of ["ink", "paper"]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.scr')`, 30_000);
        await app.run(`(() => { const s = document.createElement('style'); s.textContent = ${J(STILL)}; document.head.append(s); return true; })()`);
        await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
        await app.until(`${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
        // Fonts in, code highlighted, still pictures drawn: let it come to rest.
        await app.run(`document.fonts.ready.then(() => true)`);
        await sleep(2500);
        for (const at of ["end", "up"]) {
          if (at === "up") {
            await app.run(`(${MSGS}.scrollTop = Math.max(0, ${MSGS}.scrollTop - ${height} * 3), true)`);
            await sleep(1500);
          }
          const g = await app.send("Page.captureScreenshot", { format: "png" });
          const key = `${view}-${mode}-${at}`;
          (shots[key] ??= {})[which] = g.data;
          if (which === "cand") {
            writeFileSync(join(out, `${key}.png`), Buffer.from(g.data, "base64"));
            // A small copy to carry out of a sandbox.
            const w = await app.send("Page.captureScreenshot", { format: "webp", quality: 60, clip: { x: 0, y: 0, width, height, scale: width > 600 ? 0.6 : 1 } });
            writeFileSync(join(out, `${key}.webp`), Buffer.from(w.data, "base64"));
          }
          console.log(`SHOT ${which} ${key}`);
        }
      }
    } finally {
      await app.close();
    }
  }
}

// Compared in a page of its own: decoded by the browser, every pixel read.
const app = await openApp({ bare: true, width: 400, height: 300 });
try {
  const report = {};
  for (const [key, { base, cand }] of Object.entries(shots)) {
    if (!base || !cand) continue;
    report[key] = await app.run(`(async () => {
      const load = async (b64) => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode(); return img; };
      const [a, b] = await Promise.all([load(${J(base)}), load(${J(cand)})]);
      if (a.width !== b.width || a.height !== b.height) return { size: [a.width, a.height, b.width, b.height] };
      const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
      const da = px(a), db = px(b);
      let diff = 0, rows = new Set();
      for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 24) { diff++; rows.add(Math.floor(i / 4 / a.width)); }
      return { pct: Math.round((diff / (da.length / 4)) * 10000) / 100, px: diff, rows: rows.size };
    })()`);
  }
  console.log("HC3A_SHOTS " + J(report));
  writeFileSync(join(out, "diff.json"), J(report, null, 1));
} finally {
  await app.close();
}
