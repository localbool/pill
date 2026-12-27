// Richer toasts on screen, for the eye (Option C; owner, 16 Dec 2026; #19748; Layer 3 of the UI quality gate): the
// desktop (1440x900, a mouse), the tablet (834x1194, a finger) and the phone (390x844, a finger), each Dark and Light,
// in six states: (a) an answered ask with Open thread, a quiet View and Undo at the right; (b) a multi-part ask answered
// in part, its arc, its count and the checklist of its parts; (c) a sweep of four asks with Details open, each row's
// Thread and View; (d) a fault with Retry and Details; (e) a dismissed notice, Option C; (f) the 44px press areas drawn
// over (a) on a finger, measured for overlap (the run fails on any).
//
// Each shot is written whole as PNG into the folder given (`richer-toast-shots` by default); each viewport's corner is
// laid on its own sheet at 1x (`desktop-1x.webp`, `tablet-1x.webp`, `phone-1x.webp`). `--print` also writes the sheets
// to stdout as base64 between markers, for a sandbox that keeps only its output.
//
//   CHROME=/path/to/chrome node test/richer-toast-shots.mjs [folder] [--print]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const print = args.includes("--print");
const out = resolve(args.find((a) => !a.startsWith("--")) ?? "richer-toast-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const cropOf = (v) => (v.width <= 600 ? { x: 0, y: 0, width: v.width, height: 520 } : { x: v.width - 460, y: 0, width: 460, height: 520 });

const LONG = 600_000;
/** The states, as `__pill.toast` takes them; every `run` is a no-op added in the page. */
const STATES = [
  {
    key: "a-ask-option-c",
    t: {
      id: "shot",
      text: "Approved “Deploy Redpill 18”",
      subtitle: "Release Train in Pill",
      icon: "i-check",
      duration: LONG,
      actions: [
        { label: "Open thread", phoneLabel: "Thread", primary: true },
        { label: "View", quiet: true },
        { label: "Undo", undo: true },
      ],
    },
  },
  {
    key: "b-multipart-ring",
    t: {
      id: "shot",
      text: "Release checklist",
      duration: LONG,
      ring: { done: 2, total: 3 },
      parts: [
        { label: "Approve deploy window", done: true },
        { label: "Confirm rollback owner", done: true },
        { label: "Upload release notes", done: false },
      ],
      actions: [{ label: "Continue", primary: true }, { label: "Undo", undo: true }],
    },
  },
  {
    key: "c-batch-details",
    t: {
      id: "shot",
      text: "Approved 4 asks",
      subtitle: "Deploy Redpill 18 and 3 more",
      icon: "i-check",
      duration: LONG,
      actions: [{ label: "Undo all", undo: true }],
      openDetails: true,
      details: {
        items: ["Deploy Redpill 18", "Approve Cloudflare DNS edit", "Run Playwright visual sweep", "Publish weekly usage digest"].map((label) => ({
          label,
          actions: [{ label: "Thread", primary: true }, { label: "View" }],
        })),
      },
    },
  },
  {
    key: "d-fault-retry",
    t: {
      id: "shot",
      text: "Not sent: no connection to the hub. Try again.",
      subtitle: "Release Train in Pill",
      tone: "fault",
      icon: "i-fault",
      duration: LONG,
      actions: [{ label: "Retry", primary: true }],
      details: { summary: "The hub did not answer in time. Nothing changed: check the connection, then try again." },
    },
  },
  {
    key: "e-notice-dismissed",
    t: {
      id: "shot",
      text: "Dismissed “Weekly usage digest”",
      subtitle: "Usage report in Pill",
      icon: "i-check",
      duration: LONG,
      actions: [
        { label: "Open thread", phoneLabel: "Thread", primary: true },
        { label: "View", quiet: true },
        { label: "Undo", undo: true },
      ],
    },
  },
];

/** Shows a state alone: what was up taken down at once, then the new card. */
const raise = (t) =>
  `(() => { const t = ${J(t)}; const noop = () => {}; if (t.actions) t.actions = t.actions.map((a) => ({ ...a, run: noop })); if (t.details?.items) t.details.items = t.details.items.map((r) => ({ ...r, actions: r.actions.map((a) => ({ ...a, run: noop })) })); __pill.toast(t); return true; })()`;
/** Takes every card down by its ×, as a member would, and waits until none is up. */
const CLEAR = `(() => { for (const x of document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-x')) x.click(); return true; })()`;
const NONE = `!document.querySelector('.u-toasts .u-toast-item:not([data-leaving])')`;
const still = `(() => { const els = [...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving])')]; return els.length === 1 && els.every((e) => !e.dataset.entering && !e.getAnimations({ subtree: true }).length); })()`;

/**
 * Every press area of the front card measured: each footer button's and ×'s ::after (the 44px a finger gets), as the
 * page lays it out. Says each area's size and every pair that meets.
 */
const MEASURE = `(() => {
  const card = document.querySelector('.u-toasts .u-toast-item:not([data-leaving])');
  const els = [...card.querySelectorAll('.u-toast-foot .u-toast-a, .u-toast-foot .u-toast-det-toggle, .u-toast-x, .u-toast-det-link')].filter((e) => e.getClientRects().length);
  const px = (v) => parseFloat(v) || 0;
  const boxes = els.map((el) => {
    const r = el.getBoundingClientRect();
    const a = getComputedStyle(el, '::after');
    const row = el.closest('.u-toast-det-row');
    const label = (row ? (row.querySelector('.u-toast-det-row-l')?.textContent || '') + ': ' : '') + (el.getAttribute('aria-label') || el.textContent || '').trim();
    if (a.content === 'none' || a.position !== 'absolute') return { label, l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, own: true };
    const w = px(a.width), h = px(a.height);
    if (a.transform && a.transform !== 'none') {
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      return { label, l: cx - w / 2, t: cy - h / 2, r: cx + w / 2, b: cy + h / 2, w, h };
    }
    const l = r.left + px(a.left), t = r.top + px(a.top);
    return { label, l, t, r: l + w, b: t + h, w, h };
  });
  const meets = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const x = Math.min(a.r, b.r) - Math.max(a.l, b.l), y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (x > 0.01 && y > 0.01) meets.push([a.label, b.label, Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  }
  const gaps = [];
  const foot = boxes.filter((b) => b.label !== 'Dismiss').sort((a, b) => a.l - b.l);
  for (let i = 1; i < foot.length; i++) gaps.push(Math.round((foot[i].l - foot[i - 1].r) * 10) / 10);
  return { boxes: boxes.map((b) => ({ label: b.label, w: Math.round(b.w * 10) / 10, h: Math.round(b.h * 10) / 10 })), meets, clear: gaps };
})()`;
/** Draws each press area for the eye (the shot of state f). */
const HITMAP = `(() => { const s = document.createElement('style'); s.id = 'hitmap'; s.textContent = '.u-toasts :is(.u-toast-a, .u-toast-x, .u-toast-det-toggle, .u-toast-det-link)::after { outline: 1.5px dashed color-mix(in srgb, var(--u-fault) 80%, transparent); background: color-mix(in srgb, var(--u-fault) 14%, transparent); border-radius: 10px; }'; document.head.append(s); return true; })()`;

const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1 });
const shots = [];
const faults = [];
try {
  for (const v of VIEWS) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 1, mobile: v.finger });
    await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app.r27')`, 30_000);
      await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
      await wait(800);
      const shoot = async (state) => {
        await app.until(still, 10_000).catch(() => {});
        await wait(200);
        const file = `${v.name}-${mode === "ink" ? "dark" : "light"}-${state}`;
        const full = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, `${file}.png`), Buffer.from(full.data, "base64"));
        const crop = await app.send("Page.captureScreenshot", { format: "png", clip: { ...cropOf(v), scale: 1 } });
        shots.push({ view: v.name, label: `${v.name} ${v.width}x${v.height}, ${mode === "ink" ? "Dark" : "Light"}: ${state}`, png: crop.data });
        console.log(`shot ${file}.png`);
      };
      const fresh = async () => {
        await app.run(CLEAR);
        await app.until(NONE, 5_000).catch(() => {});
        await wait(260);
      };
      for (const s of STATES) {
        await fresh();
        await app.run(raise(s.t));
        await shoot(s.key);
      }
      // f. The press areas a finger gets, over (a) and over (c) with its Details open, measured: none may meet another.
      for (const [st, tag] of [[STATES[2], "c"], [STATES[0], "a"]]) {
        await fresh();
        await app.run(raise(st.t));
        await app.until(still, 10_000).catch(() => {});
        const m = await app.run(MEASURE);
        console.log(`hits ${v.name} ${mode} ${tag}: ${J(m)}`);
        if (!v.finger) continue;
        if (m.meets.length) faults.push(`${v.name} ${mode} ${tag}: press areas meet ${J(m.meets)}`);
        for (const b of m.boxes) if (!b.own && (b.h < 44 || b.w < 44)) faults.push(`${v.name} ${mode} ${tag}: ${b.label} press ${b.w}x${b.h} under 44px`);
        if (tag === "c") {
          await app.run(HITMAP);
          await shoot("f-hitmap-44px-batch");
          await app.run(`(document.getElementById('hitmap')?.remove(), true)`);
        }
      }
      if (v.finger) {
        await app.run(HITMAP);
        await shoot("f-hitmap-44px");
        await app.run(`(document.getElementById('hitmap')?.remove(), true)`);
      }
      // The phone's crowded footer says Thread; the desktop says Open thread and shows ⌘Z.
      const said = await app.run(`(() => { const c = document.querySelector('.u-toasts .u-toast-item:not([data-leaving])'); const vis = (el) => el && getComputedStyle(el).display !== 'none'; const a = c.querySelector('.u-toast-foot .u-toast-a'); return { first: [...a.querySelectorAll('span')].filter(vis).map((s) => s.textContent).join('') || a.textContent, kbd: vis(c.querySelector('.u-toast-k')), undoRight: c.querySelector('.u-toast-a[data-undo]').getBoundingClientRect().right }; })()`);
      console.log(`labels ${v.name} ${mode}: ${J(said)}`);
      if (v.name === "phone" && said.first !== "Thread") faults.push(`phone ${mode}: first action reads ${J(said.first)}, not Thread`);
      if (v.name === "desktop" && (said.first !== "Open thread" || !said.kbd)) faults.push(`desktop ${mode}: ${J(said)}`);
      await fresh();
    }
  }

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
  const sheets = [];
  for (const v of VIEWS) {
    const n = shots.filter((s) => s.view === v.name).length / 2;
    sheets.push(await sheet(shots.filter((s) => s.view === v.name), n, 1, `${v.name}-1x.webp`, 80));
  }
  if (print) {
    for (const name of sheets) {
      console.log(`=====BEGIN ${name} BASE64=====`);
      const b64 = readFileSync(join(out, name)).toString("base64");
      for (let i = 0; i < b64.length; i += 4000) console.log(b64.slice(i, i + 4000));
      console.log(`=====END ${name} BASE64=====`);
    }
  }
} finally {
  await app.close();
}
if (faults.length) {
  console.error(`FAULTS\n${faults.join("\n")}`);
  process.exit(1);
}
console.log("richer toasts: every press area 44px, none meeting; labels as locked");
