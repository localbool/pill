#!/usr/bin/env node
// A reply's long code as it streams in, once it is all in, and wrapped (UI Quality Gate, layer 3; md/Words.tsx
// `foldCode`): Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), Dark (ink) and Light
// (paper), on the real app against a real hub, the reply told by the stand-in node as a harness's is. Shots: mid-stream
// (the first block past its cut height), all in, the first block opened by Show all, the second block wrapped, and on the
// desktop Show all under the keyboard and under the mouse, and the wrapped block in a narrower window. With each, what
// the page drew: each block cut, whole or neither, whether one scrolls by itself, and how far Show all's words are off
// the code's edge; and, from every frame of the stream, how often the first block got shorter as it arrived. Last, on
// the desktop, a reader scrolled up into the first block's later lines as the reply ends: the lines stay, and stay where
// they are.
//
//   CHROME=/path/to/chrome node test/code-fold-shots.mjs --out /tmp/code-fold-shots [--dist <built app>] [--report]
//
// `--report`: only say what was missed (a build from before this), and exit 0.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = resolve(arg("--out", "/tmp/code-fold-shots"));
const DIST = arg("--dist", "");
const REPORT = argv.includes("--report");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [["ink", "dark"], ["paper", "light"]];

const steps = ["fetch", "verify", "unpack", "migrate", "warm", "swap", "probe", "settle"];
const LONG = Array.from({ length: 48 }, (_, i) => (i % 6 === 0 ? `// ${i / 6 + 1}. ${steps[i / 6]} the release` : `  await run("${steps[Math.floor(i / 6)]}", { step: ${i}, retries: 3 });`)).join("\n");
const WIDE = Array.from({ length: 14 }, (_, i) => `{"at":"09:${String(10 + i)}:04","step":"${steps[i % 8]}","ok":true,"took_ms":${120 + i * 37},"detail":"release checked against its signature, unpacked beside the old one and probed on the loopback address before the swap","next":"${steps[(i + 1) % 8]}"}`).join("\n");
/** Each frame's reply names its frame, so its blocks are told from the ones before it however the list draws those. */
const reply = (name) => `The rollout (${name}), step by step:\n\n\`\`\`ts\n${LONG}\n\`\`\`\n\nAnd what the last run logged:\n\n\`\`\`json\n${WIDE}\n\`\`\`\n\nEvery step passed on the first try.`;

const BLOCKS = `[...([...document.querySelectorAll('.th .msgs [data-markdown=root]')].find((r) => r.textContent.includes('(' + window.__cfTag + ')'))?.querySelectorAll('[data-markdown=code-block]') ?? [])]`;
const FACTS = `${BLOCKS}.map((b) => { const p = b.querySelector(':scope > pre'); return {
  cut: b.hasAttribute('data-cut'), whole: b.hasAttribute('data-whole'), wrap: b.hasAttribute('data-wrap'), says: b.querySelector(':scope > .pz-more')?.textContent ?? null,
  off: (() => { const m = b.querySelector(':scope > .pz-more'); if (!m) return null; const r = document.createRange(); r.selectNodeContents(m); return Math.round((r.getBoundingClientRect().left - p.getBoundingClientRect().left - parseFloat(getComputedStyle(p).paddingLeft)) * 10) / 10; })(),
  height: p.clientHeight, hides: p.scrollHeight - p.clientHeight, scrolls: p.scrollHeight - p.clientHeight > 1 && getComputedStyle(p).overflowY !== 'hidden' }; })`;
const GAP = `(() => { const s = document.querySelector('.th .msgs'); return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight); })()`;

const app = await openApp({ width: 1440, height: 900, hover: true, room: 40, ...(DIST ? { dist: resolve(DIST) } : {}) });
const base = `http://127.0.0.1:${app.port}/`;
const notes = [];
const missed = [];
let taken = 0;
let touched = false;

async function shot(tag, state) {
  const facts = { shot: `${tag}-${state}`, blocks: await app.run(FACTS), gap: await app.run(GAP) };
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${tag}-${state}.png`), Buffer.from(g.data, "base64"));
  taken++;
  notes.push(facts);
  return facts;
}
const want = (ok, what, facts) => ok || missed.push(`${what}: ${J(facts).slice(0, 700)}`);

try {
  const project = app.world.projects[0];
  await app.until(`!!__pill.the().status?.member`, 30_000);
  const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Roll out the release", harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(`thread.create: ${J(made)}`);
  const id = made.output.row.id;
  const say = async (entries) => {
    const said = await fetch(`${base}__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread: id, entries }) }).then((r) => r.json());
    if (!said.ok) throw new Error(`say: ${J(said)}`);
  };
  await say([{ kind: "message", from: member, text: "Is the release ready to roll out?" }, { kind: "text", text: "Yes: signed, checked and unpacked beside the old one." }]);
  for (const f of FRAMES) {
    for (const [mode, theme] of MODES) {
      const tag = `${f.name}-${f.width}x${f.height}${f.finger ? "-coarse" : ""}-${theme}`;
      if (!f.finger && touched) {
        await app.renew();
        touched = false;
      }
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger, screenWidth: f.width, screenHeight: f.height });
      if (f.finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        touched = true;
      }
      await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : "?mode=ink"}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
      await app.run(`(__pill.split?.dismiss?.(), __pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } }), true)`);
      await app.until(`document.querySelectorAll('.th .msgs > [data-k]').length > 0`, 30_000);
      await sleep(1_200);
      // The first block of this frame's reply is watched frame by frame.
      await app.run(`(() => {
        window.__cfTag = ${J(`${f.name}, ${theme}`)};
        const w = (window.__cf = { last: 0, shrank: [] });
        const tick = () => {
          const p = ${BLOCKS}[0]?.querySelector(':scope > pre');
          if (p && p.isConnected) { const h = p.clientHeight; if (h < w.last - 1) w.shrank.push([w.last, h, p.querySelector('code').textContent.split('\\n').length]); w.last = h; }
          w.raf = requestAnimationFrame(tick);
        };
        tick();
        return true;
      })()`);
      let trouble = null;
      const told = say([{ kind: "message", from: member, text: "Roll it out and show me each step." }, { kind: "text", text: reply(`${f.name}, ${theme}`) }]).catch((e) => (trouble = e));
      // Mid-stream: forty lines of the first block in, some eight past where it is cut.
      await app.until(`(${BLOCKS}[0]?.querySelector('pre code')?.textContent.split('\\n').length ?? 0) >= 40`, 60_000).catch(async (e) => {
        const drawn = await app.run(`[...document.querySelectorAll('.th .msgs [data-markdown=root]')].map((r) => r.textContent.slice(0, 60))`).catch(() => null);
        throw new Error(`the reply was not seen streaming: ${J({ trouble: String(trouble ?? ""), hash: await app.run("location.hash"), drawn })}`, { cause: e });
      });
      const mid = await shot(tag, "1-streaming");
      want(mid.blocks[0].whole && !mid.blocks[0].cut && !mid.blocks[0].scrolls, `${tag}: streaming, the block is whole`, mid);
      const midShrank = await app.run(`window.__cf.shrank.slice()`);
      want(midShrank.length === 0, `${tag}: the block got shorter as it streamed`, midShrank);
      await told;
      if (trouble) throw trouble;
      await app.until(`${BLOCKS}[0]?.closest('[data-markdown=root]').textContent.includes('first try.')`, 30_000);
      await sleep(900);
      const all = await app.run(`window.__cf.shrank.slice()`);
      notes.push({ shot: `${tag}-shrank`, all });
      want(all.length === 1, `${tag}: the block is cut once, as the reply ends`, all);
      const done = await shot(tag, "2-all-in");
      want(done.blocks[0].cut && done.blocks[0].says === "Show all 48 lines", `${tag}: all in, the long block is cut`, done);
      want(!done.blocks[1].cut && !done.blocks[1].scrolls, `${tag}: the short one is not`, done);
      want(done.gap <= 2, `${tag}: the thread is still at its end`, done);
      want(Math.abs(done.blocks[0].off) <= 0.5, `${tag}: Show all's words stand on the code's edge`, done);
      const MORE = `${BLOCKS}[0].querySelector(':scope > .pz-more')`;
      if (f.name === "desktop") {
        await app.run(`(${MORE}.focus({ preventScroll: true, focusVisible: true }), true)`);
        await sleep(200);
        const keyed = await app.run(`(() => { const c = getComputedStyle(${MORE}); return { seen: ${MORE}.matches(':focus-visible'), fill: c.backgroundColor, ring: c.outlineStyle }; })()`);
        await shot(tag, "2b-show-all-focus");
        want(keyed.seen && keyed.fill !== "rgba(0, 0, 0, 0)" && keyed.ring === "none", `${tag}: the keyboard on Show all tints it, with no ring`, keyed);
        const on = await app.run(`(${MORE}.blur(), (() => { const r = ${MORE}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })())`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: on.x, y: on.y });
        await sleep(300);
        await shot(tag, "2c-show-all-hover");
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      }
      await app.run(`(${MORE}.click(), true)`);
      await sleep(500);
      await app.run(`(${MORE}.scrollIntoView({ block: 'center' }), true)`);
      await sleep(400);
      const opened = await shot(tag, "2d-opened");
      want(opened.blocks[0].whole && opened.blocks[0].says === "Show less" && !opened.blocks[0].scrolls, `${tag}: opened, the block is whole with Show less`, opened);
      await app.run(`(${MORE}.click(), true)`);
      await sleep(500);
      // Opening it scrolled the thread off its end: back there by Jump to latest, as a reader goes.
      await app.run(`(document.querySelector('.th .desk-dn')?.click(), true)`);
      await app.until(`!document.querySelector('.th .desk-dn')`, 5_000);
      await sleep(300);
      await app.run(`(${BLOCKS}[1].querySelector('button.u-wrap').click(), true)`);
      await sleep(500);
      await app.run(`(${BLOCKS}[1].scrollIntoView({ block: 'center' }), true)`);
      await sleep(400);
      const wrapped = await shot(tag, "3-wrapped");
      // On a wide pane a wrapped line takes two or three rows; whatever it comes to, it never scrolls by itself.
      want(!wrapped.blocks[1].scrolls, `${tag}: wrapped, the block is no scroller of its own`, wrapped);
      want(!(await app.run(`!!document.querySelector('.th .desk-dn')`)), `${tag}: wrapped, the thread is still at its end`, wrapped);
      if (f.name === "phone") want(wrapped.blocks[1].cut && wrapped.blocks[1].says === "Show all 14 lines", `${tag}: wrapped past its height, it is cut`, wrapped);
      if (f.name === "desktop") {
        await app.send("Emulation.setDeviceMetricsOverride", { width: 760, height: f.height, deviceScaleFactor: 0, mobile: false });
        await sleep(900);
        await app.run(`(${BLOCKS}[1].scrollIntoView({ block: 'center' }), true)`);
        await sleep(400);
        const narrow = await shot(tag, "4-wrapped-narrow-760");
        want(!narrow.blocks[1].scrolls, `${tag}: in a narrower window, the wrapped block is no scroller of its own`, narrow);
      }
      await app.run(`(cancelAnimationFrame(window.__cf.raf), true)`);
    }
  }
  // Scrolled up by the wheel to the first block's 30th line or so, while the words after it stream; then the reply ends.
  await app.renew();
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
  await app.send("Page.navigate", { url: `${base}?mode=ink` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === "ink" && !!document.querySelector('.col')`, 30_000);
  await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } }), window.__cfTag = "read up", true)`);
  await app.until(`document.querySelectorAll('.th .msgs > [data-k]').length > 0`, 30_000);
  await sleep(1_200);
  // Long enough after its code that both blocks are well above the end when the reader goes back up.
  const after = Array.from({ length: 90 }, (_, i) => `Note ${i + 1}: this step kept to its time.`).join("\n\n");
  const told = say([{ kind: "message", from: member, text: "Once more, while I read back." }, { kind: "text", text: `${reply("read up")}\n\n${after}` }]);
  await app.until(`${BLOCKS}[0]?.closest('[data-markdown=root]').textContent.includes('Note 2:')`, 60_000);
  const READ = `(() => { const s = document.querySelector('.th .msgs'), t = s.getBoundingClientRect(), b = ${BLOCKS}[0], p = b.querySelector(':scope > pre'), r = p.getBoundingClientRect(), line = parseFloat(getComputedStyle(p).lineHeight);
    return { topLine: Math.round((t.top - r.top) / line) + 1, preTop: Math.round(r.top - t.top), blockBottom: Math.round(b.getBoundingClientRect().bottom - t.top), cut: b.hasAttribute('data-cut'), whole: b.hasAttribute('data-whole'), says: b.querySelector(':scope > .pz-more')?.textContent ?? null, jump: !!document.querySelector('.th .desk-dn') }; })()`;
  const at = await app.run(`(() => { const r = document.querySelector('.th .msgs').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 200) }; })()`);
  for (let i = 0; i < 40 && (await app.run(READ)).topLine > 30; i++) {
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -120 });
    await sleep(40);
  }
  await sleep(300);
  const reading = await app.run(READ);
  want(reading.jump && reading.topLine >= 20 && reading.topLine <= 30 && !(await app.run(`${BLOCKS}[0].closest('[data-markdown=root]').textContent.includes('Note 90:')`)), "read up: scrolled up into the block as the reply streams", reading);
  await shot("desktop-1440x900-dark", "5-read-up-streaming");
  await told;
  await sleep(1_500);
  const left = await app.run(READ);
  await shot("desktop-1440x900-dark", "6-read-up-all-in");
  want(left.says === "Show less" && !left.cut, "read up: the block being read stays whole, with Show less", left);
  want(Math.abs(left.preTop - reading.preTop) <= 2, "read up: the lines read stay where they are", { reading, left });
  notes.push({ shot: "read-up", reading, left });
  // Where Show less leaves that reader: said, not judged.
  await app.run(`(${BLOCKS}[0].querySelector(':scope > .pz-more').click(), true)`);
  await sleep(900);
  notes.push({ shot: "read-up-show-less", less: await app.run(READ) });
  await shot("desktop-1440x900-dark", "7-read-up-show-less");
  console.log(`read up: ${J({ reading, left })}`);
} catch (e) {
  missed.push(String(e.stack ?? e).slice(0, 600));
} finally {
  await app.close();
}
writeFileSync(join(OUT, "notes.json"), J({ taken, missed, notes }, null, 2));
console.log(`shots: ${taken} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(REPORT || (taken && !missed.length) ? 0 : 1);
