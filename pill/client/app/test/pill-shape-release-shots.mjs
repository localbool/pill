#!/usr/bin/env node
// The release card under Pill's shape rule (rul_01MACWFTBZBF11Q0BDW97AMY11, itm_01MAETHR9V83KPY5FD1EATR7F7): pictures
// from the running app on the real demo hub (`pill-hub` + the stand-in node, demo/run.mjs) in a real headless Chrome,
// never the lab. One thread publishes Tideline Build #1, then Update #2 onto it (its warnings and its icon): the card in
// the thread, its setup and relay open, the relay's command left to right and right to left, Expanded (the phone's Full
// screen), and Compare (Rev 1 against Rev 2, at a desk). Desktop 1440x900 with a
// mouse, Tablet 834x1194 and Phone 390x844 under a finger, Dark and Light.
//
//   CHROME=/path/to/chrome node test/pill-shape-release-shots.mjs --out <folder> [--tag before|after]
//
// Needs the release builds of `pill-hub` and the stand-in node (demo/run.mjs) and a built app (dist).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, uploadKept } from "./deliverables-seed.mjs";
import { SHORT_ASK, newThread, told } from "./deliverables-inline-seed.mjs";
import { createHash } from "node:crypto";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const OUT = resolve(arg("out", "test/out/pill-shape-release"));
const TAG = arg("tag", "after");
mkdirSync(OUT, { recursive: true });
// The hub says it is on a tailnet (openApp's demo hands this to the hub), so an iPhone build offers its relay row and
// the command in it is there to measure. A name that never resolves: nothing is dialled.
process.env.PILL_HUB_TAILSCALE_URL = "https://hub.invalid";

const RELEASE_MIME = "application/vnd.pill.release+json";
const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/appdrop-release-lab");
const build = (name) => readFileSync(resolve(LAB, `${name}.json`));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const APART_MS = 2_600;
const DLV = "section.dlv";
const msgs = `document.querySelector('.th .msgs')`;
const card = (id) => `document.querySelector(${J(`.th .msgs .dlc[data-deliverable="${id}"]`)})`;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

async function asFinger(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-hover", value: "none" }] });
}

async function theme(app, name) {
  await app.run(`(localStorage.setItem("pill.theme", ${J(name)}), true)`);
  await app.send("Page.reload", {});
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && document.readyState === 'complete'", 30_000);
  await sleep(500);
}

/** Build #1 after the thread's first turn, Update #2 onto it, then a second turn. */
async function seed(hub, project) {
  const t = await newThread(hub, project, `Ship Tideline ${Date.now().toString(36)}`);
  await told(hub, t, SHORT_ASK);
  await sleep(APART_MS);
  const file = registerKept(hub, { project, thread: t, name: "Tideline.ipa", mime: RELEASE_MIME, bytes: build("ios-r1") });
  const bytes = build("ios-r2");
  const head = hubRead(hub, "deliverables.get", { deliverable: file })?.head?.id;
  const att = uploadKept(hub, "Tideline.json", RELEASE_MIME, bytes);
  cmd(hub, "deliverable.commit_revision", { deliverable: file, content_ref: { kind: "attachment", attachment: att }, sha256: sha256(bytes), byte_size: bytes.length, summary: "Update 2 published", ...(head ? { expect_head: head } : {}) }, t);
  await sleep(APART_MS);
  await told(hub, t, SHORT_ASK);
  return { project, thread: t, file };
}

/** The card brought near the screen until its build pill is drawn, the card's top a third down the thread. */
async function cardInView(app, id) {
  const end = Date.now() + 45_000;
  const bring = `(() => {
    const c = ${card(id)}, m = ${msgs};
    if (!c || !m) return false;
    const cr = c.getBoundingClientRect(), mr = m.getBoundingClientRect();
    // Clear of the thread's header, which floats over the top of the list.
    m.scrollTop = Math.max(0, m.scrollTop + (cr.top - mr.top) - 140);
    return true;
  })()`;
  while (Date.now() < end) {
    await app.run(bring);
    await sleep(450);
    if (await app.run(`!!${card(id)}?.querySelector('.dlc-crop .rbc .rlc-chip.is-badge')`)) {
      await sleep(600);
      await app.run(bring);
      await sleep(300);
      return;
    }
  }
  throw new Error("the release card was not drawn in time");
}

/**
 * What the shape rule measures on the page: rings, 1px edges and square controls in the card, a thread's card with no
 * panel under it, and the code's plate lost on what it stands on (the plate and Paper's ground are one tone).
 */
const MEASURE = `(() => {
  const out = [];
  const px = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  // The tone under an element as the screen shows it: every background behind it, laid over the page's.
  const under = (el) => {
    const layers = [];
    for (let a = el; a; a = a.parentElement) layers.unshift(getComputedStyle(a).backgroundColor);
    px.clearRect(0, 0, 1, 1);
    for (const c of layers) { px.fillStyle = c; px.fillRect(0, 0, 1, 1); }
    return [...px.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  // Every drawn ring in a computed box-shadow, inset or outer: no offset, no blur, a spread, a colour that shows. Chrome
  // gives each shadow as "<colour> 0px 0px 0px 1px [inset]", the colour first, so no one spelling of it is matched.
  const rings = (v) => !v || v === "none" ? [] : v.split(/,(?![^(]*\\))/).flatMap((sh) => {
    const colour = sh.match(/[a-z][a-z-]*\\([^)]*\\)|#[0-9a-f]{3,8}\\b|\\btransparent\\b/i)?.[0] ?? "currentcolor";
    const n = (sh.replace(/[a-z][a-z-]*\\([^)]*\\)/gi, "").match(/-?[\\d.]+px/g) ?? []).map(parseFloat);
    if (n.length < 4 || n[0] !== 0 || n[1] !== 0 || n[2] !== 0 || !(n[3] > 0)) return [];
    px.clearRect(0, 0, 1, 1); px.fillStyle = "#000"; px.fillStyle = colour; px.fillRect(0, 0, 1, 1);
    return px.getImageData(0, 0, 1, 1).data[3] === 0 ? [] : [{ inset: /\\binset\\b/.test(sh) }];
  });
  const step = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  for (const q of document.querySelectorAll(".rlc-qr")) {
    const r = q.querySelector("rect");
    if (!r) continue;
    px.fillStyle = getComputedStyle(r).fill; px.fillRect(0, 0, 1, 1);
    const plate = [...px.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const s = step(plate, under(q));
    if (s < 1.08) out.push("the code's plate is lost on its ground: " + s.toFixed(3));
  }
  for (const c of document.querySelectorAll(".dlc[data-release=true]")) if (step(under(c), under(c.parentElement)) < 1.05) out.push("a card with no panel of its own");
  for (const el of document.querySelectorAll(".dlc[data-release=true], .dlc[data-release=true] > *, .rbc *, .rlc-delta, .rlc-delta *")) {
    const s = getComputedStyle(el);
    const cls = typeof el.className === "string" ? el.className : el.tagName;
    for (const r of rings(s.boxShadow)) out.push("ring" + (r.inset ? "" : " (outer)") + ": " + cls);
    for (const side of ["Top", "Right", "Bottom", "Left"]) if (s["border" + side + "Style"] !== "none" && parseFloat(s["border" + side + "Width"]) >= 1) out.push("border-" + side.toLowerCase() + ": " + cls);
    if (el.matches(".u-btn, .rlc-chip.is-badge") && parseFloat(s.borderTopLeftRadius) < 100) out.push("square control: " + cls + " " + s.borderTopLeftRadius);
  }
  return out;
})()`;

/**
 * The relay's command as drawn: 14px before its words, 4px after its button, whichever way the page reads. The words are
 * measured themselves (a range over them), never the box they lie in, which may be wider; and under both alignments a
 * screen may hand down (`.scr`'s own `left`, and `start`), since neither may move them.
 */
const RELAY = (id, rtl) => `(() => {
  const box = ${card(id)}?.querySelector('.rlc-cmd'), code = box?.querySelector('code'), btn = box?.querySelector('.u-btn');
  if (!code || !btn) return ["no relay command"];
  if (!box.getBoundingClientRect().height) return ["the relay command is not drawn"];
  const out = [];
  if ((getComputedStyle(box).direction === "rtl") !== ${rtl}) out.push("the relay's capsule does not read ${rtl ? "right to left" : "left to right"}");
  if (getComputedStyle(code).direction !== "ltr") out.push("the relay's command does not read left to right");
  const text = document.createRange();
  text.selectNodeContents(code);
  for (const align of ["left", "start"]) {
    box.style.textAlign = align;
    const b = box.getBoundingClientRect(), c = text.getBoundingClientRect(), u = btn.getBoundingClientRect();
    const [words, end] = ${rtl} ? [b.right - c.right, u.left - b.left] : [c.left - b.left, b.right - u.right];
    if (Math.abs(words - 14) > 0.6) out.push("text-align:" + align + ": the relay's words sit " + words.toFixed(1) + "px from the capsule's end, not 14");
    if (Math.abs(end - 4) > 0.6) out.push("text-align:" + align + ": the relay's button sits " + end.toFixed(1) + "px from the capsule's end, not 4");
  }
  box.style.textAlign = "";
  return out;
})()`;

const report = [];
for (const f of FRAMES) {
  const app = await openApp({ width: f.width, height: f.height, hover: !f.finger });
  try {
    if (f.finger) await asFinger(app);
    const project = app.world.projects[0];
    const w = await seed(app.hub, project);
    for (const t of ["dark", "light"]) {
      await theme(app, t);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(w.thread)} } })`);
      await app.until(`${msgs} && ${msgs}.querySelectorAll(':scope > article.ag').length > 0`, 30_000);
      await cardInView(app, w.file);
      const name = (place) => join(OUT, `release-${place}-${f.name}-${t}-${TAG}.png`);
      await app.shot(name("thread"));
      report.push({ shot: `thread-${f.name}-${t}`, lines: await app.run(MEASURE) });
      // The measure must see a ring when there is one: an outer and an inset one planted on the card's first control,
      // measured, then taken off. A check that never fires passes everything.
      const planted = await app.run(`(() => {
        const el = ${card(w.file)}?.querySelector('.rbc .u-btn');
        if (!el) return ["nothing to plant a ring on"];
        const seen = [];
        for (const ring of ["0 0 0 1px rgba(0,0,0,.2)", "inset 0 0 0 1px rgba(0,0,0,.2)"]) {
          el.style.boxShadow = ring;
          const lines = ${MEASURE};
          el.style.boxShadow = "";
          if (!lines.some((l) => l.startsWith(ring.startsWith("inset") ? "ring: " : "ring (outer): "))) seen.push("the measure missed a planted ring: " + ring);
        }
        return seen;
      })()`);
      if (planted.length) report.push({ shot: `ring-canary-${f.name}-${t}`, lines: planted });

      // Its setup folded open, so the rows that fold away show their insides.
      // Measured too, so what only shows open (the setup's steps, the relay's command) is held to the rule live.
      const opened = await app.run(`(() => { const ds = [...(${card(w.file)}?.querySelectorAll('.rlc-more') ?? [])]; for (const d of ds) d.open = true; return ds.length; })()`);
      await sleep(300);
      await app.shot(name("thread-open"));
      const shown = await app.run(`[...(${card(w.file)}?.querySelectorAll('.rlc-more[open] > .rlc-more-in') ?? [])].filter((e) => e.getBoundingClientRect().height > 0).length`);
      report.push({ shot: `thread-open-${f.name}-${t}`, lines: [...(opened ? [] : ["no setup to open"]), ...(opened && shown < opened ? ["a setup that did not open"] : []), ...(await app.run(MEASURE))] });

      for (const dir of ["ltr", "rtl"]) {
        await app.run(`(document.documentElement.dir = ${J(dir)}, ${card(w.file)}?.querySelector('.rlc-cmd')?.scrollIntoView({ block: "center" }), true)`);
        await sleep(400);
        await app.shot(name(`relay-${dir}`));
        report.push({ shot: `relay-${dir}-${f.name}-${t}`, lines: [...(await app.run(RELAY(w.file, dir === "rtl"))), ...(await app.run(MEASURE))] });
      }
      await app.run(`(document.documentElement.removeAttribute("dir"), true)`);

      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(w.file)} } })`);
      await app.until(`!!document.querySelector(${J(DLV)}) && !!document.querySelector(${J(`${DLV} .rbc .rlc-chip.is-badge`)})`, 30_000);
      await sleep(600);
      await app.shot(name("expanded"));
      report.push({ shot: `expanded-${f.name}-${t}`, lines: await app.run(MEASURE) });

      if (f.name === "desktop") {
        const has = await app.run(`!!document.querySelector(${J(`${DLV} .dlv-compare-btn`)})`);
        if (has) {
          await app.run(`(document.querySelector(${J(`${DLV} .dlv-compare-btn`)}).click(), true)`);
          // A ledger that never came is a finding, never a frame measured without it.
          const ledger = await app.until(`!!document.querySelector(".rlc-delta")`, 30_000).then(() => true, () => false);
          await sleep(600);
          await app.shot(name("compare"));
          report.push({ shot: `compare-${f.name}-${t}`, lines: [...(ledger ? [] : ["no compare ledger"]), ...(await app.run(MEASURE))] });
        } else report.push({ shot: `compare-${f.name}-${t}`, lines: ["no compare button"] });
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, `release-measure-${TAG}.json`), J(report, null, 2));
console.log(J(report));
// `before` is measured to be compared; anything else is held to the rule.
if (TAG !== "before" && report.some((r) => r.lines.length)) process.exitCode = 1;
