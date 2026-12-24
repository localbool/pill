// "Choose how iMessage connects" with three, four and five providers (setup.css `.uw-provs`, ChooseStep.tsx). The
// panel was three columns whatever the count: a fourth provider sat on a row of its own, its card ending in a
// "Plans and limits" heading over nothing. Now three sit in a row, four two by two and five or more in rows of three;
// a row after the first opens with a rule across, a row's first card has no rule before it, each row's parts line up,
// and a part with nothing to say has no heading.
//
// On the real app (`demo/run.mjs --plugins <dir>`), whose own iMessage (the demo's channel plugin, no provider named and
// nothing to say) is a bare fallback beside named providers: never a card (UX-38).
//   three: every plugin pill.dev ships (Linq, Photon, Sendblue);  four: those three and a copy of Photon named
//   "iMessage (Relay)";  five: those four and a copy of Sendblue named "iMessage (Courier)".
// On the desktop (1440x900, a mouse), the tablet (834x1194, a finger) and the phone (390x844, a finger), Dark and Light,
// each view's pointer read back from the page, never taken on trust.
// The phone has rows, not the panel: one a provider.
//
// `--shots <dir>` writes every shot whole as PNG and, per viewport, a 1x sheet; `--print` also writes the sheets to
// stdout as base64 between markers (`--print-views desktop,phone`: only those).
//
//   CHROME=/path/to/chrome node test/uux-wizard-provider-grid.test.mjs [--shots <dir>] [--print] [--print-views a,b] [--quality 70]

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const shotsAt = args.indexOf("--shots");
const out = shotsAt >= 0 ? resolve(args[shotsAt + 1] ?? "provider-grid-shots") : null;
const print = args.includes("--print");
const qi = args.indexOf("--quality");
const quality = qi >= 0 ? Number(args[qi + 1]) || 70 : 70;
const pvi = args.indexOf("--print-views");
const printViews = pvi >= 0 ? (args[pvi + 1] ?? "").split(",").filter(Boolean) : null;
if (out) mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), "../../../plugins");

/** A plugins folder of these shipped packages, and copies of others under a new id and name. */
function folder(keep, copies = []) {
  const dir = mkdtempSync(join(tmpdir(), "pill-provider-grid-"));
  for (const name of keep) cpSync(join(SHIPPED, name), join(dir, name), { recursive: true });
  for (const { from, slug, id, name } of copies) {
    cpSync(join(SHIPPED, from), join(dir, slug), { recursive: true });
    const at = join(dir, slug, "pill-plugin.json");
    writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, "utf8")), id, name }, null, 2));
  }
  return dir;
}

const RELAY = { from: "photon", slug: "relay", id: "dev.pill.relay", name: "iMessage (Relay)" };
const COURIER = { from: "sendblue", slug: "courier", id: "dev.pill.courier", name: "iMessage (Courier)" };
const ALL = ["linq", "photon", "sendblue", "telegram", "whatsapp"];
// `cols` and `rows`: the panel's shape on the desktop and the tablet.
const CASES = [
  { name: "three", n: 3, cols: 3, rows: 1, plugins: () => SHIPPED },
  { name: "four", n: 4, cols: 2, rows: 2, plugins: () => folder(ALL, [RELAY]) },
  { name: "five", n: 5, cols: 3, rows: 2, plugins: () => folder(ALL, [RELAY, COURIER]) },
];
const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const HASH = "#/assistant/lines/add-imessage";
/** The pointer the page reads, as layout-lint reads it back (`POINTER_EXPR`). */
const POINTER_EXPR = `['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' ')`;
const POINTER_MEDIA = { finger: "(any-hover: none) (pointer: coarse)", mouse: "(any-hover: hover) (pointer: fine)" };

/** The panel measured: each card's box, rules and button, and any heading over nothing. */
const MEASURE = `(() => {
  const panel = document.querySelector('.uw .uw-provs');
  if (!panel) return { panel: null, rows: document.querySelectorAll('.uw .uw-rows > li').length };
  const p = panel.getBoundingClientRect();
  const cards = [...panel.querySelectorAll(':scope > .uw-prov')].map((el) => {
    const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); const go = el.querySelector('.uw-prov-go .u-btn')?.getBoundingClientRect();
    const parts = [...el.querySelectorAll(':scope > *')].map((x) => Math.round(x.getBoundingClientRect().top));
    return { name: el.getAttribute('aria-label'), x: Math.round(b.left), y: Math.round(b.top), r: Math.round(b.right), w: Math.round(b.width), start: parseFloat(cs.borderInlineStartWidth), top: parseFloat(cs.borderTopWidth), go: go ? Math.round(go.top) : null, goB: go ? Math.round(go.bottom) : null, parts };
  });
  const bare = [...panel.querySelectorAll('.uw-prov-k h5')].filter((h) => ![...h.parentElement.children].some((x) => x !== h && x.textContent.trim())).map((h) => h.closest('.uw-prov').getAttribute('aria-label') + ': ' + h.textContent);
  const empties = [...panel.querySelectorAll('.uw-prov-k')].filter((k) => !k.children.length).length;
  return { panel: { n: panel.dataset.n, x: Math.round(p.left), r: Math.round(p.right), cols: getComputedStyle(panel).gridTemplateColumns.split(' ').length }, cards, bare, empties, scrollW: document.documentElement.scrollWidth, vw: innerWidth };
})()`;

const DIAG = `({ href: location.href, mode: document.documentElement.dataset.mode ?? null, uAt: document.documentElement.dataset.uAt ?? null, uw: !!document.querySelector('.uw'), provs: document.querySelector('.uw .uw-provs')?.dataset.n ?? null, text: (document.body?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300) })`;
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

for (const c of CASES) {
  test(`iMessage's providers, ${c.n} of them: ${c.cols} by ${c.rows} on the desktop and the tablet, every part in line, no heading over nothing`, { timeout: 600_000 }, async (t) => {
    const plugins = c.plugins();
    const app = await openApp({ width: 1440, height: 900, hover: true, plugins, scale: 1, signal: t.signal });
    try {
      for (const v of VIEWS) {
        await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
        if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        const phone = v.width <= 600;
        for (const mode of ["ink", "paper"]) {
          const what = `${c.name} ${v.name} ${mode}`;
          // From blank, once: the wizard reads the catalog only once its line is up (ChannelSetup.tsx `load`, on `link`),
          // so a fresh page's first draw is the skeleton, then the providers, never "The channels did not load".
          await app.send("Page.navigate", { url: "about:blank" });
          await wait(200);
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}${HASH}` });
          const drawn = phone ? `document.querySelectorAll('.uw .uw-rows > li').length === ${c.n}` : `document.querySelector('.uw .uw-provs')?.dataset.n === ${J(String(c.n))}`;
          await ready(app, `typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.dataset.uAt === ${J(phone ? "phone" : "desk")} && ${drawn}`, 45_000, `${what}: the providers drawn`);
          assert.equal(await app.run(POINTER_EXPR), v.finger ? POINTER_MEDIA.finger : POINTER_MEDIA.mouse, `${what}: the page reads the pointer it was given`);
          await wait(500);
          const m = await app.run(MEASURE);
          if (phone) {
            assert.equal(m.panel, null, `${what}: rows on the phone, not the panel`);
            assert.equal(m.rows, c.n, `${what}: a row a provider`);
            report.push(`${what}: ${m.rows} rows`);
          } else {
            assert.ok(m.panel, `${what}: the panel`);
            assert.equal(m.cards.length, c.n, `${what}: a card a provider`);
            assert.ok(!m.cards.some((x) => x.name === "iMessage"), `${what}: no bare iMessage card beside named providers (${J(m.cards.map((x) => x.name))})`);
            assert.equal(m.panel.cols, c.cols, `${what}: ${c.cols} columns (${J(m.panel)})`);
            const tops = [...new Set(m.cards.map((x) => x.y))].sort((a, b) => a - b);
            const lefts = [...new Set(m.cards.map((x) => x.x))].sort((a, b) => a - b);
            assert.equal(tops.length, c.rows, `${what}: ${c.rows} rows of cards (${J(m.cards)})`);
            assert.equal(lefts.length, Math.min(c.cols, c.n), `${what}: ${c.cols} columns of cards (${J(m.cards)})`);
            // None alone on a row of its own unless the row is the last of rows of three; each row as wide as the panel.
            const byRow = tops.map((t) => m.cards.filter((x) => x.y === t));
            if (c.n === 4) assert.deepEqual(byRow.map((r) => r.length), [2, 2], `${what}: two by two`);
            for (const row of byRow) {
              assert.ok(row.every((x) => x.x >= m.panel.x - 1 && x.r <= m.panel.r + 1), `${what}: inside the panel (${J(row)})`);
              const first = row.reduce((a, b) => (a.x < b.x ? a : b));
              assert.equal(first.start, 0, `${what}: ${first.name}, first in its row, has no rule before it`);
              for (const x of row.filter((x) => x !== first)) assert.equal(x.start, 1, `${what}: ${x.name} has a rule before it`);
              // Each row's parts line up across its cards: the same tops, part by part, and the buttons level.
              for (const x of row) assert.deepEqual(x.parts, row[0].parts, `${what}: ${x.name}'s parts in line with ${row[0].name}'s`);
              assert.equal(new Set(row.map((x) => x.go)).size, 1, `${what}: the buttons level (${J(row.map((x) => x.go))})`);
            }
            for (const x of m.cards) assert.equal(x.top, x.y === tops[0] ? 0 : 1, `${what}: ${x.name} ${x.y === tops[0] ? "on the first row, no rule above" : "on a later row, a rule above"}`);
            assert.deepEqual(m.bare, [], `${what}: no heading over nothing`);
            assert.ok(m.scrollW <= m.vw, `${what}: nothing wider than the page (${m.scrollW} > ${m.vw})`);
            report.push(`${what}: ${byRow.map((r) => r.length).join("+")} cards, ${m.empties} empty parts kept for the grid`);
          }
          if (out) {
            const file = `${c.name}-${v.name}-${mode === "ink" ? "dark" : "light"}`;
            const full = await app.send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
            shots.push({ view: v.name, label: `${c.n} providers · ${v.name} ${v.width}x${v.height} · ${mode === "ink" ? "Dark" : "Light"}`, png: full.data });
            console.log(`shot ${file}.png`);
          }
        }
      }
    } finally {
      await app.close();
      if (plugins !== SHIPPED) rmSync(plugins, { recursive: true, force: true });
    }
  });
}

test("the sheets: per viewport, Dark and Light across, three, four and five providers down", { timeout: 300_000 }, async (t) => {
  for (const r of report) console.log(`grid ${r}`);
  if (!out || !shots.length) return;
  const app = await openApp({ width: 1440, height: 900, bare: true, scale: 1, signal: t.signal });
  try {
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
  } finally {
    await app.close();
  }
});
