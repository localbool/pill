// Pictures of the Deliverable Surface's bar where it is shown, for looking at by eye (the 4-layer UI gate's layer 3, the
// header restructure, waves/active #18077): a long-named Markdown file with a wide table and a workbook, beside the
// thread (its default width and 360), Expanded (with the file's tools in the middle and without), Compare, an ask's
// pin and Notice Focus on a desktop (1440 by 900); Expanded on a tablet (834 by 1194, a finger); Full screen on a
// phone (390 by 844, a finger). Each is a WebP crop of the surface's top (its bar and the start of the file), small
// enough to be carried off a sandbox in its job's output. Not a test: a surface that does not open is still named.
//
//   CHROME=… MODE=dark|light node test/deliverables-header-shots.mjs <folder>
//
// Writes <surface>-<device>-<mode>.webp and manifest.json (each crop's facts and the bar's measures).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables, seedTextDeliverable } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-header-shots");
const MODES = (process.env.MODE ?? "dark,light").split(",");
// ONLY=<surface>,<surface>: just those (e.g. ONLY=side-panel-failed).
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
mkdirSync(out, { recursive: true });

const SURFACE = "section.dlv:not([data-placement=inline])";
const MD_NAME = "Q4 launch plan for the desktop beta, pricing, packaging and the rollout order by region.md";
const MD = `# Q4 launch plan

The beta opens in three waves. Each wave is gated on the one before it holding its error budget for a week.

| Region | Wave | Seats | Price (monthly) | Annual | Support hours | Owner | Status | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| United Arab Emirates | 1 | 400 | 29 | 290 | 09:00 to 21:00 | Platform | Ready | First to open, closest to the team |
| United Kingdom | 2 | 1,200 | 25 | 250 | 08:00 to 20:00 | Growth | Waiting | Opens after wave 1 holds its budget |
| Germany | 2 | 900 | 25 | 250 | 08:00 to 20:00 | Growth | Waiting | Needs the translated onboarding |
| United States | 3 | 5,000 | 24 | 240 | Around the clock | Sales | Planned | Largest wave, staffed support first |

## Risks

- Support load in wave 3 if the onboarding does not carry its own weight.
- Price testing between the UK and Germany reads as unfair if it is visible.
`;

const DESKTOP = { name: "desktop", width: 1440, height: 900, touch: false, mobile: false };
const TABLET = { name: "tablet", width: 834, height: 1194, touch: true, mobile: false };
const PHONE = { name: "phone", width: 390, height: 844, touch: true, mobile: true };

/** The bar's measures: its height, its slots, and each control's box against it. */
const BAR = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const bar = s && s.querySelector(":scope > .dlv-bar");
  if (!bar) return null;
  const br = bar.getBoundingClientRect();
  const drawn = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  return {
    w: Math.round(br.width), h: Math.round(br.height),
    slots: [...bar.children].map((el) => ({ slot: el.dataset.slot, cls: el.className, display: getComputedStyle(el).display, w: Math.round(el.getBoundingClientRect().width) })),
    controls: [...bar.querySelectorAll("button, input, [role=button], .dlv-title")].filter(drawn).map((el) => {
      const r = el.getBoundingClientRect();
      return { label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 32), x: Math.round(r.left - br.left), top: Math.round(r.top - br.top), bottom: Math.round(br.bottom - r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
    }),
  };
})()`;

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seedDeliverables(app.hub);
  const md = seedTextDeliverable(app.hub, { name: MD_NAME, mime: "text/markdown", text: MD, title: `Launch plan ${Date.now().toString(36)}` });
  // A deliverable that fails before the surface mounts (waves/active #18129).
  const failingName = "Product Launch Brief.docx";
  // On the demo's Home server, which goes away as the demo starts: offline, so Try again is offered.
  const home = rows(app.hub, "node").find((n) => /home server/i.test(String(n.name ?? "")))?.id;
  if (home) cmd(app.hub, "deliverable.register", { ...(w.project ? { project: w.project } : {}), thread: w.thread, name: failingName, media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", source: { kind: "node", node: home, path: `/home/user/${failingName}` } });
  const failing = rows(app.hub, "deliverable").find((d) => d.name === failingName)?.id;
  console.log(`seeded ${J({ ...w, md, failing })}`);
  await sleep(500);

  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const beside = async (thread, deliverable, width) => {
    await go({ kind: "thread", id: thread }, w.project);
    const card = `.dlc[data-deliverable="${deliverable}"]`;
    if (!(await wait(card))) return "no card in the thread";
    await sleep(1000);
    await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
    if (!(await wait(SURFACE))) return "the file did not open from its card";
    await sleep(900);
    if (width) {
      // As the layout test sets it: the surface's own width, the container its queries read.
      await app.run(`(() => { const s = document.querySelector(${J(SURFACE)}); Object.assign(s.style, { width: "${width}px", maxWidth: "${width}px", minWidth: "${width}px", flex: "none", justifySelf: "start" }); return true; })()`);
      await sleep(400);
    }
    const placement = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.placement`);
    return placement === "panel" ? null : `opened ${placement}, not beside the thread`;
  };
  const expanded = async (deliverable, view) => {
    await go({ kind: "deliverable", id: deliverable, ...(view ? { view } : {}) });
    if (!(await wait(SURFACE))) return "no surface";
    await wait(`${SURFACE} :is(.dlv-grid, .dla-md-body)`, 15_000);
    await sleep(800);
    return null;
  };

  const SHOTS = [
    { name: "side-panel-md", device: DESKTOP, open: () => beside(md.thread, md.deliverable) },
    { name: "side-panel-md-360", device: DESKTOP, open: () => beside(md.thread, md.deliverable, 360) },
    {
      name: "side-panel-failed",
      device: DESKTOP,
      async open() {
        if (!failing) return "not seeded";
        // As the layout test opens it: the card's crop, then the reader's trouble under the shell's bar (the machine is
        // away, so it takes the hub's wait for it).
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${failing}"]`;
        if (!(await wait(card, 30_000))) return "no card in the thread";
        await sleep(1500);
        await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
        return (await wait(".dlp .dlv-state-shell [data-reader-trouble]", 45_000)) ? (await sleep(400), null) : "no failed state beside the thread";
      },
    },
    { name: "side-panel-xlsx", device: DESKTOP, open: () => beside(w.thread, w.deliverable) },
    { name: "expanded-xlsx-tools", device: DESKTOP, open: () => expanded(w.deliverable) },
    { name: "expanded-md-no-tools", device: DESKTOP, open: () => expanded(md.deliverable) },
    { name: "compare", device: DESKTOP, open: () => expanded(w.deliverable, "compare") },
    { name: "ask-pin", device: DESKTOP, open: async () => (w.ask ? (await go({ kind: "needs", ask: w.ask }), (await wait(SURFACE)) ? (await sleep(900), null) : "the ask shows no pinned file") : "no ask was raised") },
    { name: "notice-focus", device: DESKTOP, open: async () => (w.notice ? (await go({ kind: "needs", notice: w.notice }), (await wait(SURFACE)) ? (await sleep(900), null) : "Notice Focus shows no file") : "no notice was posted") },
    { name: "expanded-xlsx", device: TABLET, open: () => expanded(w.deliverable) },
    { name: "expanded-md", device: TABLET, open: () => expanded(md.deliverable) },
    { name: "full-screen-md", device: PHONE, open: () => expanded(md.deliverable) },
    { name: "full-screen-xlsx", device: PHONE, open: () => expanded(w.deliverable) },
  ];

  for (const mode of MODES) {
    let device = null;
    for (const s of SHOTS.filter((x) => !ONLY || ONLY.has(x.name))) {
      if (s.device !== device) {
        device = s.device;
        await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
        await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
        await reload();
      }
      const file = `${s.name}-${device.name}-${mode}.webp`;
      let missing = null;
      try {
        missing = await s.open();
      } catch (e) {
        missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
      }
      await app.run(`document.querySelector(${J(SURFACE)})?.scrollIntoView({ block: "nearest" })`).catch(() => {});
      await sleep(250);
      const box = await app.run(`(() => { const s = document.querySelector(${J(SURFACE)}) ?? document.querySelector(".dlv-state-shell"); if (!s) return null; const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, placement: s.dataset.placement, context: s.dataset.context }; })()`).catch(() => null);
      const bar = await app.run(BAR).catch(() => null);
      // The surface's top: 16px of what is around it, its bar, and the start of the file. A phone's crop starts at the
      // screen's top, so the safe area over the bar is in it.
      const pad = device === PHONE ? 0 : 16;
      const x = box ? Math.max(0, box.x - pad) : 0;
      const y = box ? Math.max(0, box.y - pad) : 0;
      const cw = box ? Math.min(device.width - x, box.w + pad * 2) : device.width;
      const ch = Math.min(device.height - y, device === PHONE ? 460 : 340);
      const scale = Math.min(0.75, 900 / (cw * 2));
      const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55, clip: { x, y, width: cw, height: ch, scale } });
      writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
      manifest.push({ file, surface: s.name, device: device.name, mode, missing, box, bar, said: app.said.splice(0).filter((x) => x.level === "error").slice(-4).map((x) => x.text.slice(0, 200)) });
      console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} bar=${J(bar && { w: bar.w, h: bar.h, slots: bar.slots.map((x) => `${x.slot}:${x.display}:${x.w}`) })}`);
      await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
