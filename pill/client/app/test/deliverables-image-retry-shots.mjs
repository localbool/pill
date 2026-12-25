// Pictures of a picture whose address failed (`#38144` M1), in the real app (its shell, a hub and its node: `openApp`),
// for looking at by eye (the 4-layer UI gate's layer 2; owner sign-off evidence is the running app, never a mock-up).
// A 1344×756 JPG is kept on a thread; every read of a file's bytes by its ticket is then blocked (`Network.setBlockedURLs`
// on `/files/stream/`), so the picture's address fails, its quiet re-mint fails too, and the notice stands: "This
// picture didn’t load", with Try again. Shot as the thread's card, opened from the card (beside the thread; Full screen
// on a phone) and Expanded, on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a
// finger), in Dark and in Light; and once with the block lifted and Try again pressed (the picture drawn). Not a test:
// a surface that does not show is still shot, and named in manifest.json.
//
// `SHOT_KIND=svg`: the same for an SVG (`#38144` Minor 6), whose bytes the app reads itself: its read breaks off, its
// quiet re-mint's too, and it says it didn't load, with Try again (never "This file couldn’t be read" with nothing).
//
//   CHROME=… [SHOT_KIND=svg] node test/deliverables-image-retry-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-image-retry-shots");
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
const DIDNT = "This picture didn’t load";
const SVG_KIND = process.env.SHOT_KIND === "svg";
/** The key art as an SVG drawing of the same size and words. */
const SVG_ART = `<svg xmlns="http://www.w3.org/2000/svg" width="1344" height="756" viewBox="0 0 1344 756"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f2a4a"/><stop offset=".55" stop-color="#3a6ea5"/><stop offset="1" stop-color="#d9a441"/></linearGradient></defs><rect width="1344" height="756" fill="url(#g)"/><text x="672" y="378" fill="rgba(255,255,255,.92)" font-family="sans-serif" font-weight="600" font-size="108" text-anchor="middle" dominant-baseline="middle">Launch key art</text></svg>`;

/** A photo-like 1344×756 JPG drawn in the page, as base64. */
async function photo(app) {
  return Buffer.from(
    await app.run(`(async () => {
      const c = document.createElement("canvas"); c.width = 1344; c.height = 756;
      const g = c.getContext("2d");
      const gr = g.createLinearGradient(0, 0, 1344, 756);
      gr.addColorStop(0, "#0f2a4a"); gr.addColorStop(0.55, "#3a6ea5"); gr.addColorStop(1, "#d9a441");
      g.fillStyle = gr; g.fillRect(0, 0, 1344, 756);
      g.fillStyle = "rgba(255,255,255,.92)"; g.font = "600 108px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText("Launch key art", 672, 378);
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
  const title = `Key art ${Date.now().toString(36)}`;
  cmd(app.hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(app.hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const deliverable = SVG_KIND
    ? registerKept(app.hub, { project, thread, name: "Launch key art.svg", mime: "image/svg+xml", bytes: Buffer.from(SVG_ART) })
    : registerKept(app.hub, { project, thread, name: "Launch key art.jpg", mime: "image/jpeg", bytes: await photo(app) });
  console.log(`seeded ${J({ thread, deliverable })}`);
  await sleep(500);
  await app.send("Network.enable", {});

  const go = (screen) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: true });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  /** Every read of a file's bytes by its ticket fails (a dropped connection, as the browser sees it), or none does. */
  const block = (on) => app.send("Network.setBlockedURLs", { urls: on ? ["*/files/stream/*"] : [] });
  const CARD = `.dlc[data-deliverable="${deliverable}"]`;
  const OPEN = "section.dlv:not([data-placement=inline])";
  const notice = (scope) => wait(`[...document.querySelectorAll(${J(`${scope} :is(.dla-notice-t, .dlv-fallback-why)`)})].some((t) => t.textContent === ${J(DIDNT)})`, 25_000);
  const toCard = async () => {
    await go({ kind: "thread", id: thread });
    if (!(await wait(`!!document.querySelector(${J(CARD)})`))) return false;
    await sleep(600);
    await app.run(`document.querySelector(${J(CARD)})?.scrollIntoView({ block: "center" })`);
    return true;
  };

  const FACTS = (scope) => `(() => {
    const n = [...document.querySelectorAll(${J(`${scope} :is(.dla-notice, .dlv-fallback)`)})].at(-1), b = n?.querySelector("button");
    const r = (e) => { if (!e) return null; const x = e.getBoundingClientRect(); return { x: Math.round(x.left), y: Math.round(x.top), w: Math.round(x.width), h: Math.round(x.height) }; };
    const img = document.querySelector(${J(scope + " img.dla-img")});
    return { title: n?.querySelector(".dla-notice-t, .dlv-fallback-why")?.textContent ?? null, detail: n?.querySelector(".dla-notice-d, .dlv-fallback-next")?.textContent ?? null, action: b?.textContent?.trim() ?? null,
      notice: r(n), button: r(b), crop: r(n?.closest(".dlc-crop") ?? null),
      fits: (() => { const c = n?.closest(".dlc-crop"); if (!c || !n) return null; const a = n.getBoundingClientRect(), z = c.getBoundingClientRect(); return a.top >= z.top - 0.5 && a.bottom <= z.bottom + 0.5; })(), picture: img ? img.naturalWidth + "x" + img.naturalHeight : null,
      overflowX: document.documentElement.scrollWidth > innerWidth };
  })()`;

  const SURFACES = [
    {
      // The thread's card: the picture's crop says it didn't load, whole inside the crop; no Try again there (the crop is
      // inert: a tap opens the file, which mints afresh).
      name: "card",
      scope: CARD,
      async open() {
        if (!(await toCard())) return "no card in the thread";
        return (await notice(CARD)) ? null : "the card never said it didn't load";
      },
    },
    {
      // Opened from the card: beside the thread (the Side Panel), Expanded on a tablet, Full screen on a phone.
      name: "opened",
      scope: OPEN,
      async open() {
        if (!(await toCard())) return "no card in the thread";
        await app.run(`(() => { const c = document.querySelector(${J(CARD)}); (c.querySelector(".dlc-act") ?? c.querySelector(".dlc-crop") ?? c).click(); return true; })()`);
        if (!(await wait(`!!document.querySelector(${J(OPEN + " .dla-image")})`))) return "the picture did not open from its card";
        return (await notice(OPEN)) ? null : "the opened picture never said it didn't load";
      },
    },
    {
      name: "expanded",
      scope: OPEN,
      async open() {
        await go({ kind: "deliverable", id: deliverable });
        if (!(await wait(`!!document.querySelector(${J(OPEN + " .dla-image")})`))) return "Expanded shows no picture";
        return (await notice(OPEN)) ? null : "Expanded never said it didn't load";
      },
    },
    {
      // The connection back: Try again draws the picture where the notice was.
      name: "expanded-try-again",
      scope: OPEN,
      only: ["desktop", "phone"],
      async open() {
        await go({ kind: "deliverable", id: deliverable });
        if (!(await notice(OPEN))) return "Expanded never said it didn't load";
        await block(false);
        await app.run(`document.querySelector(${J(OPEN + " .dlv-fallback .dlv-btn.is-primary")})?.click()`);
        const drawn = await wait(`(() => { const i = document.querySelector(${J(OPEN + " img.dla-img")}); return !!i && i.naturalWidth > 0 && !document.querySelector(${J(OPEN + " .dla-img-wait")}); })()`, 25_000);
        await sleep(400);
        return drawn ? null : "Try again never drew the picture";
      },
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      for (const s of SURFACES) {
        if (s.only && !s.only.includes(device.name)) continue;
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          await block(true);
          await reload();
          missing = await s.open(device);
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        await sleep(300);
        const facts = await app.run(FACTS(s.scope)).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        const said = app.said.splice(0).filter((x) => x.level === "error" && !/ERR_BLOCKED_BY_CLIENT|files\/stream/.test(x.text)).slice(-6).map((x) => x.text.slice(0, 300));
        const g = await app.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts, said });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}${said.length ? ` said=${J(said)}` : ""}`);
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
      }
    }
  }
  await block(false);
  manifest.unshift({ thread, deliverable });
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length - 1} pictures in ${out}; ${missed.length} with something missing`);
process.exit(missed.length ? 1 : 0);
