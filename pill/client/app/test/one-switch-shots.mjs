// Every screen that drew the older switch (`.sw`, the guide's `.onb-sw`: a green track, a white knob with a shadow),
// now the kit's `.u-switch` (itm_01MAFF78PK3FB7F0122XSGHEPC), for the UI quality gate's look by eye (Layers 2 and 3).
//
// The real app on a real hub (demo/run.mjs), drawn twice: BEFORE (`BEFORE_DIST`, the app built from main) and AFTER
// (dist/). At the desktop (1440x900, a mouse), a tablet upright (834x1194, a finger) and a phone (390x844, a finger),
// each Dark and Light, and the desktop and phone right to left (Dark). Held on every switch AFTER draws:
//   - the kit's class and knob; no shadow, border or `::after` knob of its own; a capsule of the kit's size;
//   - its knob inside its track, 3px from the end it stands at: off its start, on its end, by the page's direction;
//   - off, its track off its surface by 1.5 and its knob off the track by 3 (WCAG contrast); on, `--u-button`;
//   - to a finger, 44px of tap: the points 21px off its middle, up, down and along, are the switch's own;
//   - its row as tall as BEFORE's or, to a finger, 44; its end edge where BEFORE's was, or, where the row round it
//     was put right with it (MOVED), at its own distance from the screen's end; nothing wider than the screen.
// Channels' own Settings page (settings/Channels.tsx `ChannelsPart`) is drawn by nothing in the app: the ratchet
// (u-switch-tone-step.test.mjs) reads its two switches. Not a test of the suite.
//
//   CHROME=… BEFORE_DIST=<dist built from main> node test/one-switch-shots.mjs <folder>

import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd } from "./deliverables-seed.mjs";

const out = resolve(process.argv[2] ?? "one-switch-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BUILDS = process.env.BEFORE_DIST ? [["before", resolve(process.env.BEFORE_DIST)], ["after", ""]] : [["after", ""]];
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
// Its tailnet serves the hub, so Tailscale's switch can be turned (demo/run.mjs hands the hub this environment).
process.env.PILL_HUB_TAILSCALE_URL = "https://studio.tail1234.ts.net";

const facts = [];
const misses = [];
const shots = {}; // name -> { view, before, after, sw: { before, after } }
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  if (!ok) console.log(`MISS ${at}: ${what} ${J(got)}`);
}

/** A stand-in pill-router: `/v1/capabilities` as pill-router 0.2 answers it. */
async function standIn() {
  const says = J({ service: "pill-router", version: "0.2.0", auth: { data_plane_protected: false }, grant_brokers: { antigravity: { available: false } }, models: [{ id: "claude-opus-5-5", wires: ["anthropic"], recommended_harnesses: ["claude-code"] }] });
  const server = createServer((req, res) => {
    const ok = req.url === "/v1/capabilities";
    res.writeHead(ok ? 200 : 404, { "content-type": "application/json" });
    res.end(ok ? says : "{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const router = await standIn();

const id = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;
const settings = (area, ...path) => ({ project: null, screen: { kind: "settings-page", area, ...(path.length ? { path } : {}) } });
const assistant = (tab, sel) => ({ project: null, screen: { kind: "assistant", tab, sel } });
const button = (words, within = "document") => `[...${within}.querySelectorAll('button')].find((b) => b.getClientRects().length && b.textContent.trim() === ${J(words)})`;

/** Each screen: where it is, what is done there, and the switches it holds (`scope`). `fixture`: the assistant's stand-in. */
const SCENES = [
  { name: "channel", words: "Assistant, a channel", go: assistant("lines", "line:iMessage"), fixture: {}, scope: ".asx .adp" },
  { name: "in-app", words: "Assistant, the In-app channel", go: assistant("lines", "line:In-app"), fixture: { inApp: true }, scope: ".asx .adp" },
  { name: "routine", words: "Assistant, a routine", go: assistant("lines", id("rtn", 1)), fixture: {}, scope: ".asx .adp" },
  { name: "senders", words: "Assistant, New senders", go: assistant("requests", "new-senders"), fixture: {}, scope: ".asx .adp" },
  { name: "access", words: "Assistant, a contact's access", go: assistant("approved", id("ctc", 3)), fixture: {}, scope: ".asx .acapl" },
  { name: "connection", words: "Places, Connection", go: settings("places", "connection"), scope: ".us-page" },
  { name: "add-machine", words: "Places, Add machine", go: settings("places", "add"), scope: ".us-page .ptg" },
  {
    name: "router-key",
    words: "pill-router, Change connection",
    go: settings("models", "provider", "router"),
    scope: '.us-page form[aria-label="Change pill-router connection"]',
    async act(app) {
      await app.until(`!!${button("Change connection")}`, 15_000);
      await app.run(`${button("Change connection")}.click()`);
    },
  },
  { name: "queue", words: "Queue", go: { project: null, screen: { kind: "queue" } }, scope: ".main .mhs" },
  { name: "wiki", words: "Wiki, Show archived", wiki: true, scope: ".wk .wk-arch" },
  { name: "guide", words: "Setup guide, Add your phone", guide: true, scope: ".onb .onb-relay" },
];

const MEASURE = (scope, finger) => `(() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = 'rgba(0,0,0,0)'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data].map((v) => v / 255); };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => { const f = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => Math.round(((Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)) * 100) / 100;
  const surface = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
    let s = [1, 1, 1, 1];
    for (const c of layers.reverse()) s = over(c, s);
    return s;
  };
  const r1 = (n) => Math.round(n * 10) / 10;
  const doc = document.documentElement;
  const all = [...document.querySelectorAll(${J(scope)})].flatMap((e) => [...e.querySelectorAll('[role=switch]')]).filter((e, i, a) => a.indexOf(e) === i && e.getClientRects().length && e.getBoundingClientRect().width > 0);
  return { wide: doc.scrollWidth - doc.clientWidth, switches: all.map((el) => {
    const cs = getComputedStyle(el), af = getComputedStyle(el, '::after'), i = el.querySelector(':scope > i'), is = i && getComputedStyle(i);
    // A probe for the kit's token, where the switch stands.
    const p = document.createElement('b'); p.style.cssText = 'position:absolute;background:var(--u-button)'; el.parentElement.appendChild(p);
    const button = getComputedStyle(p).backgroundColor; p.remove();
    const b = el.getBoundingClientRect(), k = i?.getBoundingClientRect();
    const under = surface(el.parentElement), track = over(rgba(cs.backgroundColor), under);
    const mid = [b.left + b.width / 2, b.top + b.height / 2];
    let tap = null;
    if (${finger}) {
      el.scrollIntoView({ block: 'center' });
      const n = el.getBoundingClientRect(), x = n.left + n.width / 2, y = n.top + n.height / 2;
      tap = [[0, 0], [0, -21], [0, 21], [-21, 0], [21, 0]].filter(([dx, dy]) => { const h = document.elementFromPoint(x + dx, y + dy); return !(h === el || el.contains(h)) && x + dx < innerWidth && y + dy < innerHeight; }).map(([dx, dy]) => { const h = document.elementFromPoint(x + dx, y + dy); return [dx, dy, h?.className?.baseVal ?? h?.className ?? h?.tagName]; });
    }
    const row = el.closest('.lnr, .akv > div, li, .stfr, .ptgr, .mhs, .wk-arch, .onb-relay')?.getBoundingClientRect();
    return {
      label: (el.getAttribute('aria-label') || document.getElementById(el.getAttribute('aria-labelledby') || '')?.textContent || '').trim().slice(0, 40),
      on: el.getAttribute('aria-checked') === 'true',
      rtl: cs.direction === 'rtl',
      disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled'),
      opacity: Number(cs.opacity),
      kit: el.matches('.u-switch') && !!i,
      edges: [cs.boxShadow, is?.boxShadow ?? 'none', cs.borderTopWidth, cs.paddingTop, af.content],
      radius: parseFloat(cs.borderTopLeftRadius),
      size: [r1(b.width), r1(b.height)],
      knob: k && { l: r1(k.left - b.left), r: r1(b.right - k.right), t: r1(k.top - b.top), b: r1(b.bottom - k.bottom) },
      filled: cs.backgroundColor === button,
      off: ratio(track, under),
      ink: is ? ratio(over(rgba(is.backgroundColor), track), track) : null,
      rect: [b.left, b.top, b.width, b.height].map(r1),
      end: r1(b.right), start: r1(b.left), mid: mid.map(r1),
      row: row ? r1(row.height) : null,
      tap,
    };
  }) };
})()`;

/** One picture of a scene, its switches settled and in view; AFTER held to the kit. */
async function shoot(app, build, name, view, scene, finger) {
  const FIRST = `document.querySelector(${J(scene.scope)})?.querySelector('[role=switch]')`;
  await app.until(`!!${FIRST}?.getClientRects().length`, 20_000);
  await wait(500);
  const got = await app.run(MEASURE(scene.scope, finger));
  await app.run(`(() => { document.activeElement?.blur?.(); ${FIRST}.scrollIntoView({ block: 'center' }); return true; })()`);
  await wait(350);
  const rects = (await app.run(MEASURE(scene.scope, false))).switches.map((s) => s.rect);
  const file = `${name}-${build}.png`;
  await app.shot(join(out, file));
  shots[name] ??= { view, words: scene.words, sw: {} };
  shots[name][build] = file;
  shots[name].sw[build] = got.switches;
  shots[name].rects = rects;
  console.log(`shot ${file}: ${got.switches.length} switch(es)`);
  if (build !== "after") return;
  hold(name, "nothing wider than the screen", got.wide <= 0, got.wide);
  const [w, h] = view === "phone" ? [40, 24] : [32, 20];
  for (const s of got.switches) {
    const at = `${name} "${s.label}" ${s.on ? "on" : "off"}${s.disabled ? " disabled" : ""}`;
    hold(at, "the kit's switch and knob", s.kit, s);
    if (!s.kit) continue;
    hold(at, "no shadow, border, padding or older knob", s.edges[0] === "none" && s.edges[1] === "none" && s.edges[2] === "0px" && s.edges[3] === "0px" && ["none", "normal"].includes(s.edges[4]), s.edges);
    hold(at, `a ${w}x${h} capsule`, s.size[0] === w && s.size[1] === h && s.radius >= h / 2, [s.size, s.radius]);
    hold(at, "its knob 3px inside its track", Math.abs(s.knob.t - 3) < 0.6 && Math.abs(s.knob.b - 3) < 0.6 && Math.abs((s.on === !s.rtl ? s.knob.r : s.knob.l) - 3) < 0.6 && s.knob.l >= 2.4 && s.knob.r >= 2.4, s.knob);
    hold(at, "dimmed only while it cannot be pressed", s.disabled ? s.opacity < 1 : s.opacity === 1, s.opacity);
    hold(at, s.on ? "on: the primary action's fill" : "off: a tone step", s.on ? s.filled : !s.filled && s.off >= 1.5 && s.ink >= 3, [s.off, s.ink]);
    if (finger) hold(at, "44px of tap", s.tap.length === 0, s.tap);
  }
}

async function open(app, mode, scene, dir) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
  await wait(400);
  if (dir === "rtl") await app.run(`(document.documentElement.dir = 'rtl', true)`);
  if (scene.fixture) await app.run(`(__pill.assistant.fixture(${J(scene.fixture)}), true)`);
  if (scene.guide) await app.run(`(__pill.onboarding.open('devices'), true)`);
  else await app.run(`(__pill.go(${J(scene.wiki ? { project: app.world.projects[0], screen: { kind: "wiki" } } : scene.go)}), true)`);
  if (scene.wiki) {
    // A tablet and a phone keep the list behind Docs.
    await app.until(`!!document.querySelector('.wk')`, 20_000);
    await wait(500);
    if (!(await app.run(`!!document.querySelector('.wk .wk-arch')?.getClientRects().length`))) await app.run(`document.querySelector('.wk-pages[aria-label="Docs"]')?.click()`);
  }
  await scene.act?.(app);
}

for (const [view, width, height, finger] of VIEWS)
  for (const [build, dist] of BUILDS) {
    const app = await openApp({ width, height, hover: !finger, dist });
    try {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: finger, maxTouchPoints: finger ? 5 : 1 });
      const project = app.world.projects[0];
      const seeded = [
        cmd(app.hub, "wiki.write", { project, slug: "old-launch-notes", title: "Old launch notes", summary: "Notes from the last launch", body: "Kept for reference.", change_summary: "Added" }),
        cmd(app.hub, "wiki.archive", { project, slug: "old-launch-notes" }),
        cmd(app.hub, "pill_router.connect", { url: router.url }),
        cmd(app.hub, "pill_router.update", { key: "sk-router-one" }),
      ];
      hold(`${view} ${build}`, "seeded", seeded.every((s) => s?.ok !== false), seeded.filter((s) => s?.ok === false));
      const runs = [["ink", "ltr"], ["paper", "ltr"], ...(view === "tablet" ? [] : [["ink", "rtl"]])];
      for (const [mode, dir] of runs)
        for (const scene of SCENES) {
          const name = `${scene.name}-${view}-${dir === "rtl" ? "rtl" : mode === "ink" ? "dark" : "light"}`;
          try {
            await open(app, mode, scene, dir);
            await shoot(app, build, name, view, scene, finger);
          } catch (e) {
            const why = String(e.message).slice(0, 300);
            misses.push(`${name} ${build}: did not draw (${why})`);
            console.log(`MISS ${name} ${build}: did not draw: ${why}`);
            await app.shot(join(out, `failed-${name}-${build}.png`)).catch(() => {});
          }
        }
    } finally {
      await app.close();
    }
  }
router.close();

// The rows and the ends: AFTER against BEFORE, switch by switch. MOVED: how far from the screen's end the switch stands
// where its row moved too: Queue's on the page's edge, the Wiki's in line with its list on the phone, and New senders' on
// the tablet, whose page now fits and has no scrollbar beside it.
const MOVED = { "queue-desktop": 16, "queue-tablet": 16, "wiki-phone": 20, "senders-tablet": 40 };
for (const [name, s] of Object.entries(shots)) {
  const { before: b, after: a } = s.sw;
  if (!a || !b) continue;
  hold(name, "the same switches, each on or off as before", J(a.map((x) => [x.label, x.on, x.disabled])) === J(b.map((x) => [x.label, x.on, x.disabled])), [b.length, a.length]);
  if (a.length !== b.length) continue;
  a.forEach((x, i) => {
    const y = b[i];
    hold(`${name} "${x.label}"`, "its row as tall as before", x.row === null || Math.abs(x.row - y.row) <= 0.5 || (s.view !== "desktop" && x.row > y.row && x.row <= 44.5), [y.row, x.row]);
    const stands = MOVED[name.replace(/-(dark|light|rtl)$/, "")];
    const off = Math.round((x.rtl ? x.start : VIEWS.find(([v]) => v === s.view)[1] - x.end) * 10) / 10;
    if (stands !== undefined) hold(`${name} "${x.label}"`, `${stands}px from the screen's end`, Math.abs(off - stands) <= 0.6, off);
    else hold(`${name} "${x.label}"`, "an edge where it was", Math.min(Math.abs(x.end - y.end), Math.abs(x.start - y.start)) <= 0.6, { before: [y.start, y.end], after: [x.start, x.end] });
  });
}

// Before | After side by side: the whole screen, then a sheet a view of every scene's switches, close.
if (BUILDS.length === 2) {
  const app = await openApp({ width: 1600, height: 1000, bare: true });
  const url = (f) => pathToFileURL(join(out, f)).href;
  const page = (body) => `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:16px;box-sizing:border-box;background:#d9d9d4;color:#121311;font:600 14px/20px system-ui">${body}</body>`;
  const draw = async (html, file, w) => {
    const f = join(out, `${file}.html`);
    writeFileSync(f, page(html));
    await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 0, mobile: false });
    await app.send("Page.navigate", { url: pathToFileURL(f).href });
    await app.until(`document.readyState === 'complete' && [...document.images].every((i) => i.complete && i.naturalWidth > 0)`, 30_000);
    const h = await app.run(`document.documentElement.scrollHeight`);
    await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: false });
    await wait(250);
    await app.shot(join(out, `${file}.png`));
  };
  try {
    for (const [name, s] of Object.entries(shots)) {
      if (!s.before || !s.after) continue;
      const w = Math.min(VIEWS.find(([v]) => v === s.view)[1], 760);
      await draw(`<div style="display:flex;gap:16px">${["before", "after"].map((b) => `<div style="width:${w}px"><div style="margin-bottom:6px">${b === "before" ? "Before" : "After"} · ${s.words}</div><img src="${url(s[b])}" style="display:block;width:${w}px"></div>`).join("")}</div>`, `compare-${name}`, w * 2 + 48);
    }
    for (const [view, vw, vh] of VIEWS)
      for (const look of ["dark", "light"]) {
        const cells = Object.entries(shots).filter(([n, s]) => n.endsWith(`-${view}-${look}`) && s.before && s.after && s.rects.length);
        const cw = Math.min(vw, 460);
        const html = cells.map(([, s]) => {
          const shown = s.rects.filter((r) => r[1] > 0 && r[1] + r[3] < vh);
          const top = Math.max(0, Math.min(...shown.map((r) => r[1])) - 40);
          const ch = Math.min(260, Math.max(...shown.map((r) => r[1] + r[3])) - top + 40);
          const x = Math.max(0, Math.min(vw - cw, Math.max(...shown.map((r) => r[0] + r[2])) - cw + 56));
          const crop = (b) => `<div><img src="${url(s[b])}" style="display:none"><div style="width:${cw}px;height:${ch}px;border-radius:12px;background:url('${url(s[b])}') -${x}px -${top}px / ${vw}px ${vh}px no-repeat"></div></div>`;
          return `<div style="break-inside:avoid"><div style="margin:0 0 6px">${s.words}</div><div style="display:flex;gap:12px">${crop("before")}${crop("after")}</div></div>`;
        });
        await draw(`<div style="margin-bottom:12px">${view[0].toUpperCase() + view.slice(1)} · ${look === "dark" ? "Dark" : "Light"} · each pair: before, after</div><div style="columns:2;column-gap:24px"><style>div[style*=break]{margin-bottom:20px}</style>${html.join("")}</div>`, `sheet-${view}-${look}`, cw * 4 + 24 * 2 + 32 + 24);
      }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ facts, misses, shots }, null, 1));
console.log(`one-switch shots: ${Object.keys(shots).length} screens in ${out}; ${facts.length} measures; ${misses.length} missed`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
