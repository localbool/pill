// The toasts on screen, for the eye (Layer 3 of the UI quality gate, #12952): the desktop (1440x900, a mouse), the
// tablet (834x1194, a finger) and the phone (390x844, a finger), each Dark and Light, in three states: the deck at
// rest (three toasts, two peeking), the deck fanned out with a card's Details open and Clear all, and "Update ready",
// which stays, below the page's bar. Each shot is written whole as PNG into the folder given (`toast-shots` by
// default); every shot's top-right corner (the phone's top) is laid on `contact-sheet.webp` (0.6x), and each viewport's
// on its own sheet at 1x (`desktop-1x.webp`, `tablet-1x.webp`, `phone-1x.webp`). `--print` also writes the sheets to
// stdout as base64 between markers, for a sandbox that keeps only its output.
//
//   CHROME=/path/to/chrome node test/toast-shots.mjs [folder] [--print]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const print = args.includes("--print");
const out = resolve(args.find((a) => !a.startsWith("--")) ?? "toast-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
/** What each shot keeps for the sheet: the corner the toasts stand in. */
const cropOf = (v) => (v.width <= 600 ? { x: 0, y: 0, width: v.width, height: 470 } : { x: v.width - 460, y: 0, width: 460, height: 470 });

/** Three toasts: one with Undo, one copy, and a failure with a subtitle, Retry and Details (in front). */
const DECK = [
  { id: "shot-undo", text: "Approved “Ship the toast deck”", icon: "i-ask", duration: 600_000, action: { label: "Undo" } },
  { id: "shot-copy", text: "Thread ID copied", icon: "i-copy", duration: 600_000 },
  {
    id: "shot-fail",
    text: "Couldn't upload report.pdf",
    subtitle: "The machine went away before it finished.",
    tone: "fault",
    duration: 600_000,
    actions: [{ label: "Retry", primary: true }],
    details: { summary: "The upload stopped after 15 minutes of reading the folder.", code: "E_UPLOAD_TIMEOUT\n  at packFolder (node/upload.rs:412)\n  at send (node/jobs.rs:88)" },
  },
];
const raise = (t) => `(__pill.toast({ ...${J(t)}${t.action ? `, action: { ...${J(t.action)}, run: () => {} }` : ""}${t.actions ? `, actions: ${J(t.actions)}.map((a) => ({ ...a, run: () => {} }))` : ""} }), true)`;
/** Every card standing still: drawn, not entering, no transition running. */
const still = `(() => { const els = [...document.querySelectorAll('.u-toasts .u-toast-item')]; return els.length > 0 && els.every((e) => !e.dataset.entering && !e.getAnimations({ subtree: true }).length); })()`;

const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1 });
const shots = [];
try {
  for (const v of VIEWS) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
    if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app.r27')`, 30_000);
      await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
      await wait(800);
      const shoot = async (state) => {
        await app.until(still, 10_000).catch(() => {});
        await wait(150);
        const file = `${v.name}-${mode}-${state}`;
        const full = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
        const crop = await app.send("Page.captureScreenshot", { format: "png", clip: { ...cropOf(v), scale: 1 } });
        shots.push({ view: v.name, label: `${v.name} ${v.width}x${v.height} · ${mode === "ink" ? "Dark" : "Light"} · ${state}`, png: crop.data });
        console.log(`shot ${file}.png`);
      };

      // 1. The deck at rest: three toasts, two peeking 10px under the front one.
      for (const t of DECK) await app.run(raise(t));
      await shoot("1-deck");

      // 2. Fanned out by the front card's Details, with Clear all (3) under the cards.
      await app.run(`(document.querySelector('.u-toast-item[data-toast="shot-fail"] .u-toast-det-toggle').click(), true)`);
      await app.until(`document.querySelector('.u-toast-stack')?.dataset.expanded === '1' && !!document.querySelector('.u-toast-clear')`, 5_000);
      await shoot("2-fanned-details");

      // 3. "Update ready", which stays: the stack below the page's bar.
      await app.run(`(document.querySelector('.u-toast-clear .u-toast-a').click(), true)`);
      await app.until(`!document.querySelector('.u-toasts .u-toast-item:not([data-leaving])')`, 5_000);
      await app.run(`__pill.showUpdate("9.9.9")`);
      await app.until(`document.querySelector('.u-toast-stack')?.dataset.persistent === '1' && !!document.querySelector('.u-toast-card[data-update=ready]')`, 10_000);
      await shoot("3-update-below-bar");
      // Where it stands against the bar, for the report.
      console.log(
        `geometry ${v.name} ${mode}: ` +
          J(await app.run(`(() => { const c = document.querySelector('.u-toast-card[data-update=ready]').getBoundingClientRect(); const bars = [...document.querySelectorAll('.pgh, .thh, header')].map((h) => h.getBoundingClientRect()).filter((r) => r.width > 0 && r.top < 120); return { card: [Math.round(c.left), Math.round(c.top), Math.round(c.right), Math.round(c.bottom)], barBottom: Math.round(Math.max(0, ...bars.map((r) => r.bottom))) }; })()`)),
      );
      await app.run(`__pill.showUpdate(null)`);
    }
  }

  // The sheets, drawn by the same Chrome: one overview of every corner at 0.6, and one per viewport at 1x (Dark over
  // Light, the three states across), sharp enough to check a 1px edge, a 28px pill and the icons' strokes.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const sheet = async (tiles, cols, scale, name, quality) => {
    const figs = tiles.map((s) => `<figure><img src="data:image/png;base64,${s.png}"><figcaption>${s.label}</figcaption></figure>`).join("");
    await app.run(`(() => { document.open(); document.write(${J(`<!doctype html><style>body{margin:0;padding:16px;background:#888;font:12px/16px system-ui;display:grid;grid-template-columns:repeat(${cols},auto);gap:12px;align-items:start;width:max-content}figure{margin:0}img{display:block;border:1px solid #444}figcaption{padding-top:4px;color:#111}</style>${figs}`)}); document.close(); return true; })()`);
    await wait(800);
    const size = await app.run(`({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })`);
    const shot = await app.send("Page.captureScreenshot", { format: "webp", quality, captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale } });
    writeFileSync(join(out, name), Buffer.from(shot.data, "base64"));
    console.log(`sheet ${name} ${size.w}x${size.h} at ${scale}: ${Math.round((shot.data.length * 0.75) / 1024)} KB`);
    return name;
  };
  const sheets = [await sheet(shots, 6, 0.6, "contact-sheet.webp", 70)];
  for (const v of VIEWS) sheets.push(await sheet(shots.filter((s) => s.view === v.name), 3, 1, `${v.name}-1x.webp`, 82));
  if (print) {
    for (const name of sheets.slice(args.includes("--print-all") ? 0 : 1)) {
      console.log(`=====BEGIN ${name} BASE64=====`);
      const b64 = readFileSync(join(out, name)).toString("base64");
      for (let i = 0; i < b64.length; i += 4000) console.log(b64.slice(i, i + 4000));
      console.log(`=====END ${name} BASE64=====`);
    }
  }
} finally {
  await app.close();
}
