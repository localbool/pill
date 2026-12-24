// Code blocks for the UI gate's visual pass (#39198 n1-n3), in the running app: a wiki page with a fenced block (a long
// line), a bare fence and a callout holding code, at Desktop (1440x900, a mouse), Tablet (834x1194, a finger) and Phone
// (390x844, a finger), in Ink and Paper, left to right and right to left, unwrapped and wrapped, and on a mouse with
// Copy hovered. Not a test (uux-wave6-w1-wiki-dom.test.mjs and uux-rtl-polish.test.mjs are):
//
//   CHROME=… node test/code-block-rtl-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json (what each shot measured, and anything missed).

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PHONE_MAX, openApp } from "./browser.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "code-block-rtl-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, a) => JSON.parse(execFileSync(HUB, ["cmd", name, J(a), "--data", hub], { maxBuffer: 64 << 20 }).toString());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const BODY = [
  "Run the release from the repository's root:",
  "",
  "```js",
  "export const release = { channel: \"redpill\", notes: \"What's New, written for people\", artifacts: [\"pill-hub\", \"pill-node\", \"pill-desktop\"] };",
  "console.log(release.channel);",
  "```",
  "",
  "```",
  "plain words in a bare fence",
  "```",
  "",
  "> [!TIP] Before you start",
  "> ```sh",
  "> pill-redpill-release --channel redpill --notes ops/whats-new-staging --sign ed25519 --upload releases.pill.dev",
  "> ```",
].join("\n");

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const BLOCKS = `[...document.querySelectorAll('.wk .wk-body [data-markdown="code-block"]')]`;
const READY = `${BLOCKS}.length === 3 && ${BLOCKS}.every((b) => b.querySelector('button.u-copy') && b.querySelector('button.u-wrap'))`;
// Each block's head: the room before the language and after the controls, by the words' side; Wrap and Copy's
// order; the pre's tab stop; whether a long line scrolls.
const MEASURE = `(() => { const rtl = getComputedStyle(document.querySelector('.wk .wk-body')).direction === 'rtl'; return ${BLOCKS}.map((b) => {
  const h = b.querySelector(':scope > [data-markdown="code-header"]'), hr = h.getBoundingClientRect(), lang = h.firstElementChild.getBoundingClientRect();
  const btns = [...h.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
  const pre = b.querySelector(':scope > pre');
  const start = rtl ? hr.right - lang.right : lang.left - hr.left;
  const end = rtl ? Math.min(...btns.map((r) => r.left)) - hr.left : hr.right - Math.max(...btns.map((r) => r.right));
  return { dir: rtl ? 'rtl' : 'ltr', start: Math.round(start), end: Math.round(end), langAtStart: rtl ? lang.left > btns[0].right : lang.right < btns[0].left, tap: Math.round(btns[0].height), stop: pre.getAttribute('tabindex'), named: pre.getAttribute('aria-label'), wrap: b.hasAttribute('data-wrap'), scroll: Math.round(pre.scrollWidth - pre.clientWidth) };
}); })()`;

const taken = [];
const missed = [];
const notes = [];

async function shotOf(app, file) {
  const box = await app.run(`(() => { const rs = ${BLOCKS}.map((b) => b.closest('.wk-co') ?? b).map((e) => e.getBoundingClientRect()); const top = Math.min(...rs.map((r) => r.top)) + scrollY, bottom = Math.max(...rs.map((r) => r.bottom)) + scrollY, left = Math.min(...rs.map((r) => r.left)), right = Math.max(...rs.map((r) => r.right)); return { x: Math.max(0, left - 16), y: Math.max(0, top - 16), w: Math.min(document.documentElement.clientWidth, right + 16) - Math.max(0, left - 16), h: bottom - top + 32 }; })()`);
  const g = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 1 } });
  writeFileSync(file, Buffer.from(g.data, "base64"));
  taken.push(file);
}

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    const project = app.world.projects[0];
    const w = cmd(app.hub, "wiki.write", { project, slug: "release-steps", title: "Release steps", summary: "Release steps, for the shots", body: BODY, expected_version: 0, change_summary: "New page" });
    if (!w.ok) throw new Error(`wiki.write: ${J(w)}`);
    for (const mode of ["ink", "paper"]) {
      for (const dir of ["ltr", "rtl"]) {
        const tag = `code-${view}-${width}x${height}${finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}-${dir}`;
        try {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
          await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "wiki", slug: "release-steps" } }), true)`);
          await app.until(READY, 30_000);
          if (dir === "rtl") await app.run(`(document.documentElement.setAttribute('dir', 'rtl'), true)`);
          await app.run(`document.fonts.ready.then(() => true)`);
          await app.run(`(${BLOCKS}[0].scrollIntoView({ block: 'start' }), window.scrollBy(0, -80), true)`);
          await wait(500);
          await shotOf(app, join(out, `${tag}.png`));
          const m = await app.run(MEASURE);
          notes.push({ shot: tag, blocks: m });
          for (const [i, b] of m.entries()) {
            if (b.dir !== dir) missed.push(`${tag} #${i}: drawn ${b.dir}`);
            if (!b.langAtStart) missed.push(`${tag} #${i}: the language is not on the words' starting side`);
            if (b.stop !== "0") missed.push(`${tag} #${i}: an unwrapped pre is not a tab stop (${b.stop})`);
            if (finger && b.tap < 44) missed.push(`${tag} #${i}: Wrap under 44px for a finger (${b.tap})`);
          }
          // Wrapped: every block's Wrap pressed; the pre leaves the tab order, its long line read whole.
          await app.run(`(${BLOCKS}.forEach((b) => b.querySelector('button.u-wrap').click()), true)`);
          await app.until(`${BLOCKS}.every((b) => b.hasAttribute('data-wrap'))`, 10_000);
          await wait(300);
          await shotOf(app, join(out, `${tag}-wrapped.png`));
          const wm = await app.run(MEASURE);
          notes.push({ shot: `${tag}-wrapped`, blocks: wm });
          // Wrap on, on every block (a page's, a bare fence's, a callout's): a disc that reads against its block, painted
          // 32px inside its 44px target under a finger (clipped to the padding box, never edge to edge).
          const on = await app.run(`${BLOCKS}.map((b) => { const w = b.querySelector('button.u-wrap'), st = getComputedStyle(w), r = w.getBoundingClientRect(); return { fill: st.backgroundColor, block: getComputedStyle(b).backgroundColor, clip: st.backgroundClip, box: Math.round(r.height), painted: Math.round(r.height - parseFloat(st.borderTopWidth) - parseFloat(st.borderBottomWidth)) }; })`);
          notes.push({ shot: `${tag}-wrapped-on`, on });
          for (const [i, o] of on.entries()) {
            if (o.fill === o.block || /rgba\(0, 0, 0, 0\)|transparent/.test(o.fill)) missed.push(`${tag}-wrapped #${i}: Wrap on does not read against its block ${J(o)}`);
            if (finger && (o.box < 44 || o.painted !== 32 || o.clip !== "padding-box")) missed.push(`${tag}-wrapped #${i}: Wrap on is not a 32px disc clipped inside its 44px target ${J(o)}`);
          }
          for (const [i, b] of wm.entries()) {
            if (b.stop !== null) missed.push(`${tag}-wrapped #${i}: a wrapped pre still takes Tab (${b.stop})`);
            if (b.scroll > 1) missed.push(`${tag}-wrapped #${i}: a wrapped line still scrolls ${b.scroll}px`);
          }
          await app.run(`(${BLOCKS}.forEach((b) => b.querySelector('button.u-wrap').click()), true)`);
          await app.until(`${BLOCKS}.every((b) => !b.hasAttribute('data-wrap'))`, 10_000);
          // A mouse: the first block's Copy and the callout's Copy hovered, each standing on its disc.
          if (!finger) {
            for (const [i, name] of [[0, "page"], [2, "callout"]]) {
              const c = await app.run(`(() => { const r = ${BLOCKS}[${i}].querySelector('button.u-copy').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
              await wait(250);
              const bg = await app.run(`(() => { const b = ${BLOCKS}[${i}]; return [getComputedStyle(b.querySelector('button.u-copy')).backgroundColor, getComputedStyle(b).backgroundColor]; })()`);
              notes.push({ shot: `${tag}-hover-${name}`, copy: bg[0], block: bg[1] });
              if (bg[0] === bg[1] || /rgba\(0, 0, 0, 0\)|transparent/.test(bg[0])) missed.push(`${tag}-hover-${name}: Copy's hover disc does not read against its block ${J(bg)}`);
              await shotOf(app, join(out, `${tag}-hover-${name}.png`));
            }
            await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
          }
        } catch (e) {
          missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !missed.length ? 0 : 1);
