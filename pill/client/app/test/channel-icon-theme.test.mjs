// A package's own monochrome icon (`icon.svg`, `stroke="currentColor"`) in the channel setup wizard takes the theme's
// ink in Dark and Light alike (ChooseStep.tsx `Pic`, setup.css `.uw-pic-mask`). Drawn as a picture (`<img>`), the SVG
// was a document of its own, where `currentColor` is black: on Dark it vanished. Now its shapes are a CSS mask over the
// mark's own `currentColor`.
//
// On the real app with the shipped plugins (`demo/run.mjs --plugins`), on the desktop (1440x900, a mouse), the tablet
// (834x1194, a finger) and the phone (390x844, a finger), each Dark and Light, on step 1 (`#/assistant/lines/add`:
// Telegram, WhatsApp) and iMessage's providers (`#/assistant/lines/add-imessage`: Linq, Photon, Sendblue):
//
//   - no `<img>` anywhere in the wizard;
//   - every package icon a `.uw-pic-mask` the frame's icon size (`--u-ic`) whose mask is the sanitised `data:image/svg+xml` and whose paint is its
//     own `color`, the same ink as the app's own icon beside it, at 3:1 or more against what it sits on;
//   - and the mask really paints: the icon's box captured with it shown and hidden differs.
//
// `--shots <dir>` writes every shot whole as PNG and, per viewport, a 1x sheet (Dark over Light, the two routes across);
// `--print` also writes the sheets to stdout as base64 between markers (`--print-views desktop,phone`: only those).
//
//   CHROME=/path/to/chrome node test/channel-icon-theme.test.mjs [--shots <dir>] [--print] [--print-views a,b] [--quality 70]

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const shotsAt = args.indexOf("--shots");
const out = shotsAt >= 0 ? resolve(args[shotsAt + 1] ?? "channel-icon-shots") : null;
const print = args.includes("--print");
const qi = args.indexOf("--quality");
const quality = qi >= 0 ? Number(args[qi + 1]) || 70 : 70;
const pvi = args.indexOf("--print-views");
const printViews = pvi >= 0 ? (args[pvi + 1] ?? "").split(",").filter(Boolean) : null;
if (out) mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// The mouse first, on the tab openApp gave a mouse; the fingers after (touch is never turned off again).
const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const ROUTES = [
  { name: "step1", hash: "#/assistant/lines/add", min: 2 },
  { name: "imessage", hash: "#/assistant/lines/add-imessage", min: 3 },
];

/** Every package icon in the wizard, measured: its box, mask, paint, ink and contrast against what it sits on. */
const MEASURE = `(() => {
  const rgb = (s) => (s.match(/[\\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const under = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length >= 3 && (c.length < 4 || c[3] > 0.5)) return c.slice(0, 3); } return [255, 255, 255]; };
  const uw = document.querySelector('.uw');
  const masks = [...uw.querySelectorAll('.uw-pic-mask')].filter((el) => el.getBoundingClientRect().width > 0);
  // The app's own icon in a row of the same make (Attach a plugin's plug, or a service's own), for the same ink.
  const own = [...uw.querySelectorAll('svg.uw-pic')].find((el) => el.getBoundingClientRect().width > 0 && el.parentElement?.classList.contains('u-row') === masks[0]?.parentElement?.classList.contains('u-row'));
  return {
    imgs: uw.querySelectorAll('img').length,
    ownInk: own ? getComputedStyle(own).color : null,
    masks: masks.map((el) => {
      const cs = getComputedStyle(el); const b = el.getBoundingClientRect();
      const mask = cs.maskImage && cs.maskImage !== 'none' ? cs.maskImage : cs.webkitMaskImage;
      return { name: (el.closest('.u-row, .uw-prov')?.querySelector('.u-row-n, .uw-prov-n, h3, h4')?.textContent ?? '').trim().slice(0, 30), w: Math.round(b.width), h: Math.round(b.height), ic: Math.round(parseFloat(cs.getPropertyValue('--u-ic'))), x: b.left, y: b.top, mask: String(mask).slice(0, 40), paint: cs.backgroundColor, ink: cs.color, contrast: ratio(rgb(cs.color), under(el)) };
    }),
  };
})()`;

const DIAG = `({ href: location.href, mode: document.documentElement.dataset.mode ?? null, uAt: document.documentElement.dataset.uAt ?? null, uw: !!document.querySelector('.uw'), masks: document.querySelectorAll('.uw .uw-pic-mask').length, text: (document.body?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300) })`;
async function ready(app, expression, ms, what) {
  try {
    return await app.until(expression, ms);
  } catch (e) {
    const seen = await app.run(DIAG).catch((x) => `(unread: ${x.message})`);
    throw new Error(`${what}: ${e.message}\nthe page: ${J(seen)}`);
  }
}

const shots = [];
const report = [];

test("a package's monochrome icon takes the theme's ink in Dark and Light, on the desktop, the tablet and the phone", { timeout: 600_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, plugins: true, scale: 1, signal: t.signal });
  try {
    for (const v of VIEWS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
      if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const phone = v.width <= 600;
      for (const mode of ["ink", "paper"]) {
        for (const r of ROUTES) {
          const what = `${v.name} ${mode} ${r.name}`;
          await app.send("Page.navigate", { url: "about:blank" });
          await wait(200);
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}${r.hash}` });
          await ready(app, `typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.dataset.uAt === ${J(phone ? "phone" : "desk")} && document.querySelectorAll('.uw .uw-pic-mask').length >= ${r.min}`, 45_000, `${what}: the wizard drawn with its package icons`);
          await wait(400);
          const m = await app.run(MEASURE);
          report.push({ view: v.name, mode, route: r.name, ownInk: m.ownInk, masks: m.masks.map((x) => `${x.name}:${x.ink}@${x.contrast}`) });
          assert.equal(m.imgs, 0, `${what}: no <img> in the wizard`);
          assert.ok(m.masks.length >= r.min, `${what}: ${m.masks.length} package icons (at least ${r.min})`);
          for (const x of m.masks) {
            assert.ok(x.ic >= 16, `${what}: the frame's icon size --u-ic reads ${x.ic}px`);
            assert.deepEqual([x.w, x.h], [x.ic, x.ic], `${what}: ${x.name} is the frame's icon size, --u-ic (${J(x)})`);
            assert.match(x.mask, /^url\("data:image\/svg\+xml;charset=utf-8,/, `${what}: ${x.name} is masked by its sanitised icon (${J(x)})`);
            assert.equal(x.paint, x.ink, `${what}: ${x.name} is painted in its own currentColor (${J(x)})`);
            assert.ok(x.contrast >= 3, `${what}: ${x.name} at ${x.contrast}:1 against what it sits on (at least 3) (${J(x)})`);
            if (m.ownInk) assert.equal(x.ink, m.ownInk, `${what}: ${x.name} in the same ink as the app's own icon beside it`);
          }
          // The mask paints: the first icon's box, shown and hidden, captured differ.
          const f = m.masks[0];
          const clip = { x: Math.max(0, f.x - 2), y: Math.max(0, f.y - 2), width: 24, height: 24, scale: 4 };
          const shown = await app.send("Page.captureScreenshot", { format: "png", clip });
          await app.run(`(document.querySelector('.uw .uw-pic-mask').style.visibility = 'hidden', true)`);
          await wait(100);
          const hidden = await app.send("Page.captureScreenshot", { format: "png", clip });
          await app.run(`(document.querySelector('.uw .uw-pic-mask').style.visibility = '', true)`);
          assert.notEqual(shown.data, hidden.data, `${what}: ${f.name}'s icon paints something`);
          if (out) {
            await wait(150);
            const file = `${v.name}-${mode === "ink" ? "dark" : "light"}-${r.name}`;
            const full = await app.send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
            writeFileSync(join(out, `${file}-icon4x.png`), Buffer.from(shown.data, "base64"));
            shots.push({ view: v.name, label: `${v.name} ${v.width}x${v.height} · ${mode === "ink" ? "Dark" : "Light"} · ${r.name}`, png: full.data });
            console.log(`shot ${file}.png`);
          }
        }
      }
    }
    for (const r of report) console.log(`ink ${r.view} ${r.mode} ${r.route}: own=${r.ownInk} | ${r.masks.join(" | ")}`);

    if (out && shots.length) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      const sheets = [];
      for (const v of VIEWS) {
        const tiles = shots.filter((t) => t.view === v.name);
        const figs = tiles.map((t) => `<figure><img src="data:image/png;base64,${t.png}"><figcaption>${t.label}</figcaption></figure>`).join("");
        await app.run(`(() => { document.open(); document.write(${J(`<!doctype html><style>body{margin:0;padding:16px;background:#888;font:12px/16px system-ui;display:grid;grid-template-columns:repeat(2,auto);gap:12px;align-items:start;width:max-content}figure{margin:0}img{display:block;border:1px solid #444}figcaption{padding-top:4px;color:#111}</style>${figs}`)}); document.close(); return true; })()`);
        await wait(800);
        const size = await app.run(`({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
        const shot = await app.send("Page.captureScreenshot", { format: "webp", quality, captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 1 } });
        const name = `${v.name}-1x.webp`;
        writeFileSync(join(out, name), Buffer.from(shot.data, "base64"));
        console.log(`sheet ${join(out, name)} ${size.w}x${size.h}: ${Math.round((shot.data.length * 0.75) / 1024)} KB`);
        sheets.push(name);
      }
      if (print) {
        for (const name of sheets.filter((n) => !printViews || printViews.includes(n.replace(/-1x\.webp$/, "")))) {
          console.log(`=====BEGIN ${name} BASE64=====`);
          const b64 = readFileSync(join(out, name)).toString("base64");
          for (let i = 0; i < b64.length; i += 4000) console.log(b64.slice(i, i + 4000));
          console.log(`=====END ${name} BASE64=====`);
        }
      }
    }
  } finally {
    await app.close();
  }
});
