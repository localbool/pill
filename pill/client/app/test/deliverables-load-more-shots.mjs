// Pictures of a text too large to read whole in the Deliverable Surface (`CodeAndDocsAdapter`), for looking at by eye (the
// 4-layer UI gate's layer 3): a ~5 MB log opened from Files beside its folder (the side panel) after one Load more, the
// same Expanded, a 1.4 MB Markdown document on its Source (Preview a press away) and a 5.5 MB one shown a window at a
// time (no Preview), on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger),
// in Dark and in Light. Not a test: a view that does not open is still shot, and named in manifest.json with what was
// missing.
//
//   CHROME=… node test/deliverables-load-more-shots.mjs <folder>
//
// Writes <surface>-<device>-<mode>.png (surface: panel-log, expanded-log, panel-md-source, panel-md-windowed) and
// manifest.json.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "load-more-shots");
mkdirSync(out, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const dir = mkdtempSync(join(tmpdir(), "pill-load-more-shots-"));
const LOG = join(dir, "build.log");
const MD = join(dir, "notes.md");
const HUGE_MD = join(dir, "handbook.md");
writeFileSync(LOG, Array.from({ length: 100_000 }, (_, i) => `${String(i).padStart(6, "0")}  12:04:${String(i % 60).padStart(2, "0")}  INFO  build  step ${i} of the release build — compiled, linked and checked\n`).join(""));
const para = (i) => `## Part ${i}\n\nThe words of part ${i}, with a [link](https://example.com/${i}) and **bold** words in them.\n\n`;
writeFileSync(MD, Array.from({ length: 13_000 }, (_, i) => para(i)).join(""));
writeFileSync(HUGE_MD, Array.from({ length: 50_000 }, (_, i) => para(i)).join(""));

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const node = (rows(app.hub, "node").find((n) => !n.revoked) ?? rows(app.hub, "node")[0]).id;
  const go = (path, view) => app.run(`__pill.go({ project: null, screen: { kind: "files", node: ${J(node)}, path: ${J(path)}${view ? `, view: ${J(view)}` : ""} } })`);
  const wait = (sel, ms = 45_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  /** One Load more, then the text scrolled to where the two windows meet, the bar under it. */
  const loadOnce = async () => {
    const before = await app.run(`document.querySelector('.main .dla-long .dla-plain')?.textContent.length ?? 0`);
    await app.run(`(() => { const b = document.querySelector('.main .dla-more [data-more]'); b?.focus(); b?.click(); return true; })()`);
    await app.until(`(document.querySelector('.main .dla-long .dla-plain')?.textContent.length ?? 0) > ${before}`, 30_000).catch(() => null);
    await sleep(300);
  };

  const SURFACES = [
    {
      name: "panel-log",
      async open() {
        await go(LOG);
        if (!(await wait(".main .dla-more [data-more]"))) return "the log did not open a window at a time";
        await loadOnce();
        return null;
      },
    },
    {
      name: "expanded-log",
      async open() {
        await go(LOG, "expanded");
        if (!(await wait(".main .dla-more [data-more]"))) return "the log did not open Expanded";
        return null;
      },
    },
    {
      name: "panel-md-source",
      async open() {
        await go(MD);
        if (!(await wait('.main .dla-md .dla-tools[aria-label="Document view"]'))) return "no Preview and Source row";
        await sleep(400);
        return null;
      },
    },
    {
      name: "panel-md-windowed",
      async open() {
        await go(HUGE_MD);
        if (!(await wait(".main .dla-md .dla-more"))) return "the long document did not open a window at a time";
        await sleep(400);
        return null;
      },
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app
          .run(`(() => {
            const s = document.querySelector(".main section.dlv"); if (!s) return null;
            const r = s.getBoundingClientRect();
            const bar = s.querySelector(".dla-more")?.getBoundingClientRect();
            return {
              placement: s.dataset.placement, w: Math.round(r.width), h: Math.round(r.height),
              bar: bar ? { top: Math.round(bar.top), bottom: Math.round(bar.bottom), h: Math.round(bar.height) } : null,
              readout: s.querySelector(".dla-more-t")?.textContent ?? null,
              buttons: [...s.querySelectorAll(".dla-more button, .dla-tools button")].map((b) => ({ t: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height), off: b.disabled, pressed: b.getAttribute("aria-pressed") })),
              alerts: [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 120)),
            };
          })()`)
          .catch(() => null);
        if (facts) facts.said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        await app.shot(join(out, file));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
