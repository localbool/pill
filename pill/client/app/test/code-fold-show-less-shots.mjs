#!/usr/bin/env node
// Show less on a reply's long code, and its buttons' tint (UI Quality Gate, layer 3; what is held to is
// test/code-fold-show-less-browser.test.mjs): Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844,
// finger), Dark (ink) and Light (paper), on the real app against a real hub. Shots: deep in an open block with Show less
// at hand, and as the press leaves it; Wrap, Copy and Show all under the keyboard (and, with a mouse, the pointer); in a
// question's answer, a late answer and a second opinion, Show all under the keyboard, and Wrap on, alone and with the
// keyboard on it. A shell block stands under each card's code. On a phone, Show less at the thread's end after a short last
// line too: as it falls there, and on a screen that puts the block's top in the fade under the question docked, at its
// highest (its size in the file's name). shots.json says each one's file, where the block's top
// stands, and where in the shot the button is.
//
//   CHROME=/path/to/chrome node test/code-fold-show-less-shots.mjs --out /tmp/show-less-shots [--dist <built app>]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp, ownThread } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = resolve(arg("--out", "/tmp/show-less-shots"));
const DIST = arg("--dist", "");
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
const code = (n) => Array.from({ length: n }, (_, i) => (i % 6 === 0 ? `// ${i / 6 + 1}. ${steps[(i / 6) % 8]} the release` : `await run("${steps[Math.floor(i / 6) % 8]}", { step: ${i} });`)).join("\n");
const fence = (n) => `\`\`\`ts\n${code(n)}\n\`\`\``;
const shell = "\n\nThen check every host:\n\n```sh\n./rollout.sh --check all\n```";
const after = Array.from({ length: 24 }, (_, i) => `${i + 1}. Host ${i + 1} kept to its time and stayed healthy.`).join("\n");
const now = Date.now();
/** Another thread, as the cards name it: none of this hub's. */
const PEER = "thr_01M9DF68C0KN5V8R26FZKNZVJ9";
const CARDS = [
  { kind: "peer_ask", ask_id: "pask_shot1", direction: "outgoing", peer_thread: PEER, peer_label: "Gateway work", question: "Which steps does the rollout run?", blocking: true, asked_at: now - 40_000, wait_ms: 300_000, woke: false, state: "answered", answer: `These, in order:\n\n${fence(40)}${shell}`, answered_at: now - 6_000 },
  { kind: "peer_answer", ask_id: "pask_shot2", peer_thread: PEER, peer_label: "Backoffice", arrival: "late", answer: `The older ones, for comparison:\n\n${fence(40)}${shell}` },
  { kind: "consult", consult_id: "cst_00aa11bb22cc33dd", model: "gpt-6.1-sol", harness: "codex", effort: "high", question: "Is the order of the steps right?", blocking: true, state: "done", started_at: now - 74_000, duration_ms: 72_000, answer: `Yes, with the swap last:\n\n${fence(40)}${shell}` },
];

const MSGS = `document.querySelector('.th .msgs')`;
const inBlock = (where, sel) => `document.querySelector(${J(`${where} [data-markdown=code-block]`)})${sel ? `.querySelector(${J(sel)})` : ""}`;
const REPLY = ".th .msgs .txb";
const MORE = inBlock(REPLY, ":scope > .pz-more");

const app = await openApp({ width: 1440, height: 900, hover: true, room: 40, ...(DIST ? { dist: resolve(DIST) } : {}) });
const shots = [];
let touched = false;
async function shot(tag, state, el) {
  const facts = await app.run(`(() => { const t = ${MSGS}.getBoundingClientRect(), b = (${el}).closest('[data-markdown=code-block]').getBoundingClientRect(), r = (${el}).getBoundingClientRect(); return { blockTop: Math.round(b.top - t.top), box: [r.left, r.top, r.width, r.height].map(Math.round), block: [b.left, b.top, b.width, b.height].map(Math.round), fill: getComputedStyle(${el}).backgroundColor, under: getComputedStyle((${el}).closest('[data-markdown=code-block]')).backgroundColor }; })()`);
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  const file = `${tag}-${state}.png`;
  writeFileSync(join(OUT, file), Buffer.from(g.data, "base64"));
  shots.push({ file, tag, state, ...facts });
}
async function press(el) {
  const p = await app.run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
  if (touched) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 });
  await sleep(700);
}
const centred = async (el, block = "center") => (await app.run(`((${el}).scrollIntoView({ block: ${J(block)} }), true)`), await sleep(500));

try {
  await app.until(`!!__pill.the().status?.member`, 30_000);
  const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
  const made = async (title, entries) => {
    const { id } = await ownThread(app, title);
    const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread: id, entries: [{ kind: "message", from: member, text: "Show me each step of the rollout." }, ...entries], every_ms: 3, chunk: 400 }) }).then((r) => r.json());
    if (!said.ok) throw new Error(`say: ${J(said)}`);
    return id;
  };
  const rollout = await made("Roll out the release", [{ kind: "text", text: `The rollout, step by step:\n\n${fence(48)}\n\nHow each host took it:\n\n${after}` }]);
  const closing = await made("Roll out one host", [{ kind: "text", text: `The rollout, step by step:\n\n${fence(48)}\n\nThat is all of it.` }]);
  const asked = await made("Compare the rollout steps", [{ kind: "text", text: "I asked the gateway thread, and had the order checked." }, ...CARDS]);
  for (const f of FRAMES) {
    for (const [mode, theme] of MODES) {
      const tag = `${f.name}-${theme}`;
      if (!f.finger && touched) await app.renew();
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger, screenWidth: f.width, screenHeight: f.height });
      if (f.finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      }
      touched = f.finger;
      const open = async (id) => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app') && !!__pill.the().status?.member`, 30_000);
        await app.run(`(__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
        await app.until(`location.hash.includes(${J(id)}) && !!document.querySelector('.th .msgs [data-markdown=code-block]')`, 30_000);
        await sleep(1_800);
      };
      await open(rollout);
      await centred(MORE);
      await press(MORE);
      await centred(MORE, "end");
      await shot(tag, "1-show-less-at-hand", MORE);
      await press(MORE);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      await sleep(300);
      await shot(tag, "2-show-less-pressed", MORE);
      await app.run(`(${MORE}.blur(), true)`);
      for (const [name, sel] of [["wrap", "button.u-wrap"], ["copy", "button.u-copy"], ["show-all", ":scope > .pz-more"]]) {
        const el = inBlock(REPLY, sel);
        await centred(inBlock(REPLY));
        await app.run(`(${el}.focus({ preventScroll: true, focusVisible: true }), true)`);
        await sleep(300);
        await shot(tag, `3-keyboard-${name}`, el);
        await app.run(`(${el}.blur(), true)`);
        if (f.finger) continue;
        const at = await app.run(`(() => { const r = ${el}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
        await sleep(300);
        await shot(tag, `3-pointer-${name}`, el);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      }
      if (f.name === "phone") {
        const size = (height) => app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height, deviceScaleFactor: 0, mobile: f.finger, screenWidth: f.width, screenHeight: height });
        const ends = `(() => { const s = ${MSGS}; return Math.round(${inBlock(REPLY)}.getBoundingClientRect().top - s.getBoundingClientRect().top - (s.scrollHeight - s.scrollTop - s.clientHeight)); })()`;
        const less = async (state) => {
          await open(closing);
          await app.run(`(${MORE}.click(), true)`);
          await sleep(500);
          if (await app.run(`!!document.querySelector('.th .desk-dn')`)) await app.run(`(document.querySelector('.th .desk-dn').click(), true)`);
          await sleep(900);
          await app.run(`(${MORE}.click(), true)`);
          await sleep(900);
          await shot(tag, state, MORE);
        };
        await less("6-at-the-end");
        const height = f.height + 49 - (await app.run(ends));
        await size(height);
        await less(`6-at-the-end-in-the-fade-${f.width}x${height}`);
        await size(f.height);
      }
      await open(asked);
      await app.run(`(() => { for (const b of document.querySelectorAll('.th .msgs :is(.peer-more,.cns-more)[aria-expanded=false]')) b.click(); return true; })()`);
      await sleep(600);
      for (const [name, where] of [["question", ".th .msgs .peer:not(.lt)"], ["late-answer", ".th .msgs .peer.lt"], ["second-opinion", ".th .msgs .cns"]]) {
        const el = inBlock(where, ":scope > .pz-more");
        await centred(el);
        await app.run(`(${el}.focus({ preventScroll: true, focusVisible: true }), true)`);
        await sleep(300);
        await shot(tag, `4-card-${name}`, el);
        await app.run(`(${el}.blur(), true)`);
        const wrap = inBlock(where, "button.u-wrap");
        await centred(inBlock(where), "start");
        await app.run(`(${MSGS}.scrollTop -= 120, ${wrap}.click(), ${wrap}.blur(), true)`);
        await sleep(500);
        await shot(tag, `5-wrap-on-${name}`, wrap);
        await app.run(`(${wrap}.focus({ preventScroll: true, focusVisible: true }), true)`);
        await sleep(300);
        await shot(tag, `5-wrap-on-keyboard-${name}`, wrap);
        await app.run(`(${wrap}.click(), ${wrap}.blur(), true)`);
        await sleep(300);
      }
    }
  }
} finally {
  await app.close();
  writeFileSync(join(OUT, "shots.json"), J(shots, null, 2));
}
console.log(`shots: ${shots.length} taken`);
for (const s of shots) console.log(`${s.file} blockTop=${s.blockTop} fill=${s.fill} under=${s.under}`);
