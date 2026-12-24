// Pictures of picture deliverables (`#19139`), for looking at by eye (the 4-layer UI gate's layer 2): a 1344×756 JPG, a
// 1024×1024 transparent PNG, an SVG and a 64×64 icon as a thread's cards (inline: each fitted whole in its crop, no
// tools), opened beside the thread from its card (the Side Panel; Expanded on a tablet, Full screen on a phone), the
// PNG on the checkerboard, Expanded, a Mark placed on a zoomed and panned picture, an Inbox card while the picture
// opens (its bytes held), and Notice Focus; on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390
// by 844, a finger), in Dark and in Light. Each picture's facts say where each picture sits in its view (`inside`,
// `centred`), whether tools show in a card, what the page said (errors), failed reads and sideways overflow. Not a
// test: a surface that does not open is still shot, and named in manifest.json.
//
//   CHROME=… node test/deliverables-image-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-image-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

/** A picture drawn in the page: base64 bytes of `type`. A photo-like gradient with marks at its corners and centre. */
async function picture(app, w, h, type, transparent) {
  return Buffer.from(
    await app.run(`(async () => {
      const c = document.createElement("canvas"); c.width = ${w}; c.height = ${h};
      const g = c.getContext("2d");
      if (!${transparent}) {
        const gr = g.createLinearGradient(0, 0, ${w}, ${h});
        gr.addColorStop(0, "#0f2a4a"); gr.addColorStop(0.55, "#3a6ea5"); gr.addColorStop(1, "#d9a441");
        g.fillStyle = gr; g.fillRect(0, 0, ${w}, ${h});
        g.fillStyle = "#e5484d";
        for (const [x, y] of [[0, 0], [${w} - ${w} / 10, 0], [0, ${h} - ${h} / 10], [${w} - ${w} / 10, ${h} - ${h} / 10]]) g.fillRect(x, y, ${w} / 10, ${h} / 10);
        g.fillStyle = "rgba(255,255,255,.92)"; g.font = "600 " + Math.round(${h} / 7) + "px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText("${w} × ${h}", ${w} / 2, ${h} / 2);
      } else {
        g.fillStyle = "#3a6ea5"; g.beginPath(); g.arc(${w} / 2, ${h} / 2, ${Math.min(w, h)} / 2.6, 0, Math.PI * 2); g.fill();
        g.fillStyle = "#d9a441"; g.beginPath(); g.arc(${w} / 2, ${h} / 2, ${Math.min(w, h)} / 5, 0, Math.PI * 2); g.fill();
        g.strokeStyle = "#e5484d"; g.lineWidth = Math.max(2, ${w} / 64); g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, ${w} - g.lineWidth, ${h} - g.lineWidth);
      }
      const b = await new Promise((r) => c.toBlob(r, ${J(type)}, 0.9));
      const buf = new Uint8Array(await b.arrayBuffer());
      let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    })()`),
    "base64",
  );
}

const SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1f3b5c"/><stop offset="1" stop-color="#6aa3d9"/></linearGradient></defs><rect width="960" height="540" fill="url(#g)"/><path d="M80 420 L300 200 L460 340 L600 240 L880 420 Z" fill="#d9a441"/><circle cx="760" cy="130" r="56" fill="#f4f1ea"/><text x="80" y="110" font-family="sans-serif" font-size="56" font-weight="600" fill="#f4f1ea">Diagram.svg</text></svg>`,
);

const manifest = [];
const app = await openApp({ width: 1440, height: 900, listen: true });
try {
  // ---------------------------------------------------------------------------------------------------- seed
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Brand pictures ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const files = [
    { key: "icon", name: "App icon 64.png", mime: "image/png", bytes: await picture(app, 64, 64, "image/png", true) },
    { key: "svg", name: "Diagram.svg", mime: "image/svg+xml", bytes: SVG },
    { key: "png", name: "Logo mark 1024.png", mime: "image/png", bytes: await picture(app, 1024, 1024, "image/png", true), notice: "The transparent logo mark is ready." },
    { key: "jpg", name: "Hero photo 1344x756.jpg", mime: "image/jpeg", bytes: await picture(app, 1344, 756, "image/jpeg", false), notice: "The hero photo is ready for the landing page." },
  ];
  const seeded = {};
  for (const f of files) {
    const deliverable = registerKept(app.hub, { project, thread, name: f.name, mime: f.mime, bytes: f.bytes });
    let notice = null;
    if (f.notice) {
      const key = `i19139-${f.key}-${Date.now().toString(36)}`;
      const posted = cmd(app.hub, "notice.post", { text: f.notice, key, ...(project ? { project } : {}), thread }, thread);
      notice = J(posted).match(/"(ntc_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1] ?? rows(app.hub, "notice").find((n) => n.key === key || n.text === f.notice)?.id ?? null;
      const head = hubRead(app.hub, "deliverables.get", { deliverable })?.deliverable?.head_revision ?? null;
      if (notice) cmd(app.hub, "deliverable.pin", { notice, deliverables: [{ deliverable, ...(head ? { revision: head } : {}) }] });
    }
    seeded[f.key] = { deliverable, notice, bytes: f.bytes.length };
    await sleep(50);
  }
  console.log(`seeded ${J(seeded)}`);
  await sleep(500);

  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  /** Holds every read of a file's bytes by its ticket, so a picture stays opening. */
  const hold = async (on) => {
    if (on) await app.send("Fetch.enable", { patterns: [{ urlPattern: "*/files/stream/*", requestStage: "Request" }] });
    else await app.send("Fetch.disable", {}).catch(() => {});
  };
  const card = (key) => `.dlc[data-deliverable="${seeded[key].deliverable}"]`;
  const OPEN = "section.dlv:not([data-placement=inline])";
  /** Every picture in view drawn and fitted (no wait surface left), or the time runs out. */
  const pictures = (scope) => wait(`(() => { const v = [...document.querySelectorAll(${J(scope + " .dla-image")})]; return v.length > 0 && v.every((p) => !p.querySelector(".dla-img-wait") && (p.querySelector("img.dla-img")?.naturalWidth ?? 0) > 0); })()`, 20_000);
  const press = (scope, label) => app.run(`(() => { const b = [...document.querySelectorAll(${J(scope + " button.dla-tool")})].find((x) => x.textContent.trim() === ${J(label)} || x.title === ${J(label)} || x.getAttribute("aria-label") === ${J(label)}); if (!b) return false; b.click(); return true; })()`);
  const mouse = async (points) => {
    const [a, ...rest] = points;
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: a.x, y: a.y, button: "left", buttons: 1, clickCount: 1 });
    for (const p of rest) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "left", buttons: 1 });
    const z = rest.at(-1) ?? a;
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: z.x, y: z.y, button: "left", buttons: 0, clickCount: 1 });
  };
  /** Opens a card's file from its crop (beside the thread, Expanded or Full screen by the room there is). */
  const openFromCard = async (key) => {
    await go({ kind: "thread", id: thread });
    if (!(await wait(`!!document.querySelector(${J(card(key))})`))) return "no card in the thread";
    await sleep(800);
    await app.run(`(() => { const c = document.querySelector(${J(card(key))}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
    if (!(await wait(`!!document.querySelector(${J(OPEN + " .dla-image")})`))) return "the picture did not open from its card";
    if (!(await pictures(OPEN))) return "the opened picture never drew";
    await sleep(500);
    return null;
  };

  /** Where each picture on the page sits, and what else the page shows that it should not. */
  const FACTS = `(() => {
    const r = (e) => e ? (({ top, bottom, left, right, width, height }) => ({ top: Math.round(top), bottom: Math.round(bottom), left: Math.round(left), right: Math.round(right), w: Math.round(width), h: Math.round(height) }))(e.getBoundingClientRect()) : null;
    const shown = (e) => !!e && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden" && e.getBoundingClientRect().height > 0;
    const vw = innerWidth, vh = innerHeight;
    const pics = [...document.querySelectorAll(".dla-image")].map((p) => {
      const view = p.querySelector(".dla-viewport"), img = p.querySelector("img.dla-img"), crop = p.closest(".dlc-crop");
      const v = r(view), i = r(img);
      const onScreen = !!v && v.bottom > 0 && v.top < vh && v.right > 0 && v.left < vw;
      const fits = !!(v && i) && i.top >= v.top - 1 && i.bottom <= v.bottom + 1 && i.left >= v.left - 1 && i.right <= v.right + 1;
      return {
        placement: p.dataset.placement,
        name: p.querySelector(".dla-viewport")?.getAttribute("aria-label") ?? "",
        onScreen,
        crop: r(crop), view: v, img: i,
        natural: img?.naturalWidth ? img.naturalWidth + "x" + img.naturalHeight : null,
        zoom: p.querySelector(".dla-readout")?.textContent ?? null,
        inside: fits,
        visible: !!(v && i) && Math.min(i.bottom, v.bottom) - Math.max(i.top, v.top) > 4 && Math.min(i.right, v.right) - Math.max(i.left, v.left) > 4,
        centred: !!(v && i) && Math.abs((i.top + i.bottom) / 2 - (v.top + v.bottom) / 2) <= 1.5 && Math.abs((i.left + i.right) / 2 - (v.left + v.right) / 2) <= 1.5,
        tools: shown(p.querySelector(".dla-tools")),
        waiting: shown(p.querySelector(".dla-img-wait")),
        checker: p.querySelector(".dla-stage")?.hasAttribute("data-checker") ?? false,
        sel: r(p.querySelector(".dla-sel")),
        notice: p.querySelector(".dla-notice-t")?.textContent ?? null,
      };
    });
    const doc = document.scrollingElement;
    const failed = performance.getEntriesByType("resource").filter((e) => /\\/files\\//.test(e.name) && e.responseStatus >= 400).map((e) => new URL(e.name).pathname.slice(0, 40) + " " + e.responseStatus);
    const broken = [...document.querySelectorAll("img")].filter((m) => m.complete && m.naturalWidth === 0 && m.getAttribute("src")).length;
    return { pics, overflowX: doc.scrollWidth > doc.clientWidth + 1, failed, brokenImgs: broken };
  })()`;

  const SURFACES = [
    {
      // The thread's cards: the photo and the logo mark (posted last, so nearest the end), each whole in its crop.
      name: "thread-cards",
      async open() {
        await go({ kind: "thread", id: thread });
        if (!(await wait(`document.querySelectorAll(".dlc .dla-image").length >= 2`))) return "no picture cards in the thread";
        await app.run(`document.querySelector(${J(card("png"))})?.scrollIntoView({ block: "center" })`);
        if (!(await pictures(`${card("jpg")}`)) || !(await pictures(`${card("png")}`))) return "the cards' pictures never drew";
        await sleep(600);
        return null;
      },
    },
    {
      // The SVG and the 64×64 icon's cards: the icon at 1:1, never blown up.
      name: "thread-cards-svg-icon",
      async open(device) {
        // A phone shows about two cards: the icon's (first in the thread) at the middle, the SVG's under it.
        await app.run(`document.querySelector(${J(card(device.name === "phone" ? "icon" : "svg"))})?.scrollIntoView({ block: "center" })`);
        if (!(await pictures(`${card("svg")}`)) || !(await pictures(`${card("icon")}`))) return "the SVG's or the icon's card never drew";
        await sleep(500);
        return null;
      },
    },
    { name: "open-jpg", open: () => openFromCard("jpg") },
    {
      name: "open-png-checker",
      async open() {
        const missing = await openFromCard("png");
        if (missing) return missing;
        if (!(await press(OPEN, "Checkerboard"))) return "no Checkerboard tool";
        await sleep(300);
        return null;
      },
    },
    {
      name: "expanded-png",
      async open() {
        await go({ kind: "deliverable", id: seeded.png.deliverable });
        if (!(await pictures(OPEN))) return "Expanded shows no picture";
        await sleep(500);
        return null;
      },
    },
    {
      name: "expanded-svg",
      async open() {
        await go({ kind: "deliverable", id: seeded.svg.deliverable });
        if (!(await pictures(OPEN))) return "Expanded shows no SVG";
        await sleep(500);
        return null;
      },
    },
    {
      // Zoomed in twice, panned by a drag, then a point marked at a third across and two thirds down what shows.
      name: "mark-zoomed-panned",
      async open() {
        await go({ kind: "deliverable", id: seeded.jpg.deliverable });
        if (!(await pictures(OPEN))) return "Expanded shows no picture";
        await sleep(400);
        await press(OPEN, "Zoom in");
        await press(OPEN, "Zoom in");
        await sleep(200);
        const v = await app.run(`(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector(${J(OPEN + " .dla-viewport")}).getBoundingClientRect())`);
        await mouse([v, { x: v.x - 40, y: v.y - 30 }, { x: v.x - 80, y: v.y - 60 }]);
        await sleep(200);
        if (!(await press(OPEN, "Mark"))) return "no Mark tool";
        await sleep(200);
        const p = await app.run(`(() => {
          const v = document.querySelector(${J(OPEN + " .dla-viewport")}).getBoundingClientRect(), i = document.querySelector(${J(OPEN + " img.dla-img")}).getBoundingClientRect();
          const l = Math.max(v.left, i.left), t = Math.max(v.top, i.top), r = Math.min(v.right, i.right), b = Math.min(v.bottom, i.bottom);
          return { x: l + (r - l) / 3, y: t + (b - t) * 2 / 3, fx: (l + (r - l) / 3 - i.left) / i.width, fy: (t + (b - t) * 2 / 3 - i.top) / i.height };
        })()`);
        await mouse([p]);
        await sleep(600);
        this.clicked = p;
        return null;
      },
      extra() {
        return { clicked: this.clicked ?? null };
      },
    },
    {
      // The cards while the photo's bytes are held: their wait surface, never a blank crop. No Inbox draws a file's crop
      // (a notice's file is one line in its row, on every device: owner, 16 Dec 2026), so the thread's cards are shot.
      name: "inbox-loading",
      async open() {
        await hold(true);
        await reload();
        await go({ kind: "thread", id: thread });
        if (!(await wait(`document.querySelectorAll(".dlc .dla-image").length >= 2`))) return "no picture cards in the thread";
        await app.run(`document.querySelector(${J(card("jpg"))})?.scrollIntoView({ block: "center" })`).catch(() => {});
        if (!(await wait(`!!document.querySelector(".dlc .dla-img-wait, .dlc .dlv-skel")`, 15_000))) return "no loading state shown";
        await sleep(400);
        return null;
      },
      async after() {
        await hold(false);
      },
    },
    {
      name: "notice-focus",
      async open() {
        if (!seeded.jpg.notice) return "no notice was posted";
        await reload();
        await go({ kind: "needs", notice: seeded.jpg.notice });
        if (!(await pictures(OPEN))) return "Notice Focus shows no picture";
        await app.run(`document.querySelector(${J(OPEN)})?.scrollIntoView({ block: "nearest" })`).catch(() => {});
        await sleep(600);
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
        const file = `${s.name}-${device.name}-${mode.name}.jpg`;
        let missing = null;
        try {
          missing = await s.open(device);
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app.run(FACTS).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        if (s.extra) Object.assign(facts, s.extra());
        const said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}${said.length ? ` said=${J(said)}` : ""}`);
        await s.after?.();
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
      }
    }
  }
  manifest.unshift({ seeded });
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length - 1} pictures in ${out}; ${missed.length} with something missing`);
process.exit(0);
