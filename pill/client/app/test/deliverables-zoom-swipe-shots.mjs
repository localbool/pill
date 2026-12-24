// Pictures for the 4-layer UI gate's layer 2 (`itm_01MAFPWJTX50W8YDHXYQSZP3G9`, board `#53101`), on the real app
// against a real hub (demo/run.mjs): a picture and a 6-page PDF, each a card in a thread and pinned in a notice. The
// panel is the Side Panel beside the thread on a desktop, the notice's own on a tablet and a phone (whose cards open
// Expanded or Full screen at once):
//
//   a-image-panel          the picture in the panel (its canvas says it opens big)
//   b-image-panel-zoomed   pinched in there, on a point (Ctrl+wheel, then the iPad app's event): still in the panel
//   c-image-expanded       the canvas clicked (a finger's tap on a tablet and a phone): Expanded, or Full screen
//   d-image-expanded-zoomed then pinched in there
//   e-pdf-panel-swiped     the PDF in the panel, after a trackpad's sideways flick: one page on
//   f-pdf-expanded-swiped  the PDF Expanded, after two flicks: two pages on
//   g-image-notice, h-image-notice-expanded (desktop only) a notice's pinned picture, then clicked: Expanded
//   i-pdf-panel-zoomed     (phone only) the PDF pinched in there: Fit width stands where Find does, the row still one line
//
// on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and Light.
// Each picture's facts (placement, zoom, page, data-expandable, the cursor, what the page said) go to manifest.json. Not
// a test: a surface that does not open is still shot, and named.
//
//   CHROME=… node test/deliverables-zoom-swipe-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, rows } from "./deliverables-seed.mjs";
import { reportPdf } from "./pdf-fixture.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-zoom-swipe-shots");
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

async function photo(app, w, h) {
  return Buffer.from(
    await app.run(`(async () => {
      const c = document.createElement("canvas"); c.width = ${w}; c.height = ${h};
      const g = c.getContext("2d");
      const gr = g.createLinearGradient(0, 0, ${w}, ${h});
      gr.addColorStop(0, "#0f2a4a"); gr.addColorStop(0.55, "#3a6ea5"); gr.addColorStop(1, "#d9a441");
      g.fillStyle = gr; g.fillRect(0, 0, ${w}, ${h});
      g.fillStyle = "#e5484d";
      for (const [x, y] of [[0, 0], [${w} * 0.9, 0], [0, ${h} * 0.9], [${w} * 0.9, ${h} * 0.9]]) g.fillRect(x, y, ${w} / 10, ${h} / 10);
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 2;
      for (let x = 0; x < ${w}; x += ${w} / 12) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ${h}); g.stroke(); }
      for (let y = 0; y < ${h}; y += ${h} / 8) { g.beginPath(); g.moveTo(0, y); g.lineTo(${w}, y); g.stroke(); }
      g.fillStyle = "rgba(255,255,255,.92)"; g.font = "600 " + Math.round(${h} / 9) + "px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText("Hero ${w} × ${h}", ${w} / 2, ${h} / 2);
      const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      const buf = new Uint8Array(await b.arrayBuffer());
      let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    })()`),
    "base64",
  );
}

const manifest = [];
const app = await openApp({ width: 1440, height: 900, listen: true });
try {
  const project = rows(app.hub, "project")[0]?.id ?? null;
  const title = `Zoom and swipe ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const seeded = {
    jpg: registerKept(app.hub, { project, thread, name: "Hero photo 1344x756.jpg", mime: "image/jpeg", bytes: await photo(app, 1344, 756) }),
    pdf: registerKept(app.hub, { project, thread, name: "Quarterly report.pdf", mime: "application/pdf", bytes: Buffer.from(reportPdf({ pages: 6, pad: 64, title: "Quarterly report" })) }),
  };
  // Each pinned in a notice of its own: where a tablet and a phone read a file in a panel.
  const notices = {};
  for (const [key, text] of [["jpg", "The hero photo is ready for the landing page."], ["pdf", "The quarterly report is ready."]]) {
    const k = `zoom-${key}-${Date.now().toString(36)}`;
    const posted = cmd(app.hub, "notice.post", { text, key: k, ...(project ? { project } : {}), thread }, thread);
    notices[key] = J(posted).match(/"(ntc_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1] ?? rows(app.hub, "notice").find((n) => n.key === k || n.text === text)?.id;
    if (!notices[key]) throw new Error("the notice was not posted");
    const head = hubRead(app.hub, "deliverables.get", { deliverable: seeded[key] })?.deliverable?.head_revision ?? null;
    cmd(app.hub, "deliverable.pin", { notice: notices[key], deliverables: [{ deliverable: seeded[key], ...(head ? { revision: head } : {}) }] });
  }
  console.log(`seeded ${J({ ...seeded, notices })}`);
  await sleep(500);

  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const OPEN = "section.dlv:not([data-placement=inline])";
  const card = (key) => `.dlc[data-deliverable="${seeded[key]}"]`;
  const drawn = () => wait(`(() => { const i = document.querySelector(${J(OPEN + " img.dla-img")}); return !!i && i.naturalWidth > 0 && !document.querySelector(${J(OPEN + " .dla-img-wait")}); })()`);
  const pdfDrawn = () => wait(`(() => { const p = document.querySelector(${J(OPEN + " .dla-pdf-page")}); const c = p?.querySelector("canvas"); return !!p && !p.hidden && !!c && c.width > 0 && p.querySelectorAll(".textLayer span").length > 0; })()`, 30_000);
  const mid = (sel) => app.run(`(() => { const r = document.querySelector(${J(sel)})?.getBoundingClientRect(); return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null; })()`);
  const click = async (p) => {
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none" });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1 });
  };
  const wheel = (p, deltaX, deltaY, modifiers = 0) => app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX, deltaY, modifiers, button: "none" });
  /** One trackpad flick sideways with its momentum. */
  const flick = async (p) => {
    for (const dx of [6, 14, 22, 26, 20, 15, 11, 8, 6, 4, 3, 2, 1, 1]) await wheel(p, dx, 0);
    await sleep(400);
  };
  const openFromCard = async (key) => {
    await go({ kind: "thread", id: thread });
    if (!(await wait(`!!document.querySelector(${J(card(key))})`))) return "no card in the thread";
    await sleep(800);
    await app.run(`(() => { const c = document.querySelector(${J(card(key))}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
    if (!(await wait(`!!document.querySelector(${J(OPEN + (key === "pdf" ? " .dla-pdf" : " .dla-image"))})`))) return "it did not open from its card";
    if (!(await (key === "pdf" ? pdfDrawn() : drawn()))) return "it never drew";
    await sleep(500);
    return null;
  };

  const FACTS = `(() => {
    const s = document.querySelector(${J(OPEN)});
    const v = s?.querySelector(".dla-viewport");
    return {
      placement: s?.dataset.placement ?? null,
      zoom: s?.querySelector(".dla-zoom, .pdfe-zoom-val")?.textContent ?? null,
      page: s?.querySelector(".dla-pageno input")?.value ?? null,
      expandable: v ? v.hasAttribute("data-expandable") : null,
      pinchSurface: !!s?.querySelector("[data-pinch-zoom]"),
      cursor: v ? getComputedStyle(v).cursor : null,
      // Its tools stand on one line: how far apart their middles are, top to bottom.
      toolsSpread: (() => { const m = [...(s?.querySelectorAll(".dla-tools > *") ?? [])].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => b.top + b.height / 2); return m.length ? Math.round(Math.max(...m) - Math.min(...m)) : null; })(),
      overflowX: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1,
    };
  })()`;

  /** A press where the picture is: a mouse's click, or a finger's tap on a touch screen. */
  const press = async (device, p) => {
    if (!device.touch) return click(p);
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  /** The file pinned in its notice, drawn and in sight. */
  const openNotice = async (key) => {
    await reload();
    await go({ kind: "needs", notice: notices[key] });
    if (!(await (key === "pdf" ? pdfDrawn() : drawn()))) return "the notice's file never drew";
    await app.run(`document.querySelector(${J(OPEN + " .dla-viewport, " + OPEN + " .dla-pdf-view")})?.scrollIntoView({ block: "center" })`);
    await sleep(600);
    return null;
  };
  const placement = () => app.run(`document.querySelector(${J(OPEN)})?.dataset.placement`);
  /** The panel: beside the thread on a desktop, the notice's own on a tablet and a phone. */
  const openPanel = async (device, key) => {
    const missing = device.touch ? await openNotice(key) : await openFromCard(key);
    if (missing) return missing;
    const at = await placement();
    return at === "panel" ? null : `opened ${at}, not in a panel`;
  };
  /** The canvas pressed: the file opens big. */
  const expand = async (device) => {
    const p = await mid(`${OPEN} .dla-viewport`);
    if (!p) return "no canvas";
    await press(device, p);
    const want = device.name === "phone" ? "mobile" : "fullpage";
    if (!(await wait(`document.querySelector(${J(OPEN)})?.dataset.placement === ${J(want)}`, 8_000))) return `the press did not open it big (${await placement()})`;
    if (!(await drawn())) return "opened big, it never drew";
    await sleep(500);
    return (await app.run(`document.querySelector(${J(OPEN + " .dla-viewport")}).hasAttribute("data-fitted")`)) ? null : "opened big, not fitted to it";
  };
  const zoomed = () => app.run(`parseInt(document.querySelector(${J(OPEN + " .dla-zoom")})?.textContent ?? "0", 10)`);
  /** A laptop's trackpad pinch (Chrome's Ctrl+wheel), then the iPad app's (the shell's event), on one point. */
  const pinchIn = async () => {
    const z0 = await zoomed();
    const at = await placement();
    const b = await app.run(`(() => { const r = document.querySelector(${J(OPEN + " img.dla-img")}).getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.62), y: Math.round(r.top + r.height * 0.4) }; })()`);
    for (let i = 0; i < 6; i++) await wheel(b, 0, -8, 2);
    await sleep(200);
    const z1 = await zoomed();
    const taken = await app.run(`(() => { const el = document.elementFromPoint(${b.x}, ${b.y}); return [["start", 1], ["change", 1.3], ["change", 1.5], ["end", 1.5]].every(([phase, scale]) => { const e = new CustomEvent("pill:trackpad-pinch", { bubbles: true, cancelable: true, detail: { phase, scale, clientX: ${b.x}, clientY: ${b.y} } }); el.dispatchEvent(e); return e.defaultPrevented; }); })()`);
    await sleep(400);
    const z2 = await zoomed();
    if (!(z1 > z0 * 1.3 && z2 > z1 * 1.3 && taken)) return `the pinches did not zoom: ${z0}% → ${z1}% → ${z2}% (taken ${taken})`;
    if ((await placement()) !== at) return "a pinch moved it";
    if (await app.run(`Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.01`)) return "the page itself zoomed";
    return null;
  };
  /** The PDF pinched in on its page: past Fit width, its row no taller. */
  const pinchPdf = async () => {
    const LOOK = `(() => { const s = document.querySelector(${J(OPEN)}); return { w: s.querySelector(".dla-pdf-page").getBoundingClientRect().width, row: s.querySelector(".dla-tools").getBoundingClientRect().height }; })()`;
    const was = await app.run(LOOK);
    const p = await app.run(`(() => { const r = document.querySelector(${J(OPEN + " .dla-pdf-page")}).getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.3), y: Math.round(r.top + r.height * 0.25) }; })()`);
    for (let i = 0; i < 8; i++) await wheel(p, 0, -20, 2);
    await sleep(700);
    await pdfDrawn();
    const now = await app.run(LOOK);
    if (!(now.w > was.w * 1.2)) return `the pinch did not zoom the page: ${was.w}px → ${now.w}px`;
    return Math.abs(now.row - was.row) < 1 ? null : `the pinch changed the row's height: ${was.row}px → ${now.row}px`;
  };
  /** `n` flicks turn exactly `n` pages, from the page it stands on (a surface moved from the panel keeps its page). */
  const swipePages = async (n) => {
    const at = () => app.run(`Number(document.querySelector(${J(OPEN + " .dla-pageno input")})?.value ?? 0)`);
    const from = await at();
    const p = await app.run(`(() => { const r = document.querySelector(${J(OPEN + " .dla-pdf-view")}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round((Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2) }; })()`);
    for (let i = 0; i < n; i++) await flick(p);
    await sleep(300);
    const to = await at();
    await pdfDrawn();
    await sleep(400);
    return to === from + n ? null : `${n} flicks went from page ${from} to ${to}`;
  };

  const SURFACES = [
    {
      name: "a-image-panel",
      async open(device) {
        const missing = await openPanel(device, "jpg");
        if (missing) return missing;
        const p = await mid(`${OPEN} .dla-viewport`);
        if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none" });
        return (await app.run(`document.querySelector(${J(OPEN + " .dla-viewport")}).hasAttribute("data-expandable")`)) ? null : "the canvas does not say it opens";
      },
    },
    { name: "b-image-panel-zoomed", open: async (device) => (await openPanel(device, "jpg")) ?? (await pinchIn()) },
    { name: "c-image-expanded", open: async (device) => (await openPanel(device, "jpg")) ?? (await expand(device)) },
    { name: "d-image-expanded-zoomed", open: async (device) => (await openPanel(device, "jpg")) ?? (await expand(device)) ?? (await pinchIn()) },
    { name: "e-pdf-panel-swiped", open: async (device) => (await openPanel(device, "pdf")) ?? (await swipePages(1)) },
    {
      name: "f-pdf-expanded-swiped",
      async open() {
        await reload();
        await go({ kind: "deliverable", id: seeded.pdf });
        if (!(await pdfDrawn())) return "Expanded shows no PDF";
        await sleep(500);
        return swipePages(2);
      },
    },
    { name: "i-pdf-panel-zoomed", only: "phone", open: async (device) => (await openPanel(device, "pdf")) ?? (await pinchPdf()) },
    { name: "g-image-notice", only: "desktop", open: () => openNotice("jpg") },
    { name: "h-image-notice-expanded", only: "desktop", open: async (device) => (await openNotice("jpg")) ?? (await expand(device)) },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        if (s.only && s.only !== device.name) continue;
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open(device);
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        const facts = await app.run(FACTS).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        if (!missing && !(facts.toolsSpread < 8)) missing = `the tools wrap (${facts.toolsSpread}px apart)`;
        const said = app.said.splice(0).filter((x) => x.level === "error").slice(-6).map((x) => x.text.slice(0, 300));
        const g = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}${said.length ? ` said=${J(said)}` : ""}`);
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
        await sleep(200);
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
process.exit(missed.length ? 3 : 0);
