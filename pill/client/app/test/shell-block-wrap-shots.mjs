#!/usr/bin/env node
// A shell block (Play, design/canvas.css) and the cards' Wrap (UI Quality Gate, layer 3; what is held to is
// test/code-fold-show-less-browser.test.mjs): Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844,
// finger), Dark (ink) and Light (paper), on the real app against a real hub. Shots, of the screen and of the block alone
// at twice its size: a shell block in a reply, a question's answer, a late answer and a second opinion, at rest, with the
// keyboard on Wrap, on Copy, on a Wrap that is on and on Run, and with its command's output (the keyboard on its Copy
// too); in the reply, a command stopped before it printed, one while it runs and one that printed more than is shown; and each card with
// Wrap off and on.
// shots.json says each one's file and where its block, Wrap and Copy stand.
//
//   CHROME=/path/to/chrome node test/shell-block-wrap-shots.mjs --out /tmp/shell-shots [--dist <built app>] [--frames desktop,phone]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp, ownThread } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = resolve(arg("--out", "/tmp/shell-shots"));
const DIST = arg("--dist", "");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ONLY = arg("--frames", "desktop,tablet,phone").split(",");
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => ONLY.includes(f.name));
const MODES = [["ink", "dark"], ["paper", "light"]];
const URL_ = "https://releases.example.com/rollout/2026-12-28/linux-x86_64/gateway-node.tar.gz";
const TS = `\`\`\`ts\nconst release = { channel: "beta", url: "${URL_}" };\nexport default release;\n\`\`\``;
const SH = `\`\`\`sh\necho "every host is on the new release: 12 healthy, 0 waiting, 0 failed, checked twice each"\n\`\`\``;
const answer = (first) => `${first}\n\n${TS}\n\nThen check every host:\n\n${SH}`;
// Lines short of the card's width, longer than a block's head: a card's blocks as wide as the card, Wrap off or on.
const short = (first) => `${first}\n\n\`\`\`ts\nconst release = "beta-2026-12-28";\nexport default release;\n\`\`\`\n\nThen check every host:\n\n\`\`\`sh\nmake check\n\`\`\``;
// The stand-in's own (crates/sync/examples/stand_in_node.rs): pieces printed one after another, the first after a moment.
const MORE = ["stand-in:stream 4000", "stand-in:stream 12"].map((c) => `\n\nThen:\n\n\`\`\`sh\n${c}\n\`\`\``).join("");
const now = Date.now();
/** Another thread, as the cards name it: none of this hub's. */
const PEER = "thr_01M9DF68C0KN5V8R26FZKNZVJ9";
const ENTRIES = [
  { kind: "text", text: answer("The release, as it is set:") + MORE },
  { kind: "peer_ask", ask_id: "pask_shell1", direction: "outgoing", peer_thread: PEER, peer_label: "Gateway work", question: "Which release does the rollout take?", blocking: true, asked_at: now - 40_000, wait_ms: 300_000, woke: false, state: "answered", answer: answer("This one:"), answered_at: now - 6_000 },
  { kind: "peer_answer", ask_id: "pask_shell2", peer_thread: PEER, peer_label: "Backoffice", arrival: "late", answer: answer("The one before, for comparison:") },
  { kind: "consult", consult_id: "cst_00aa11bb22cc33de", model: "gpt-6.1-sol", harness: "codex", effort: "high", question: "Is that the right release?", blocking: true, state: "done", started_at: now - 74_000, duration_ms: 72_000, answer: answer("Yes:") },
  // The same three, their code short of the card's width.
  { kind: "peer_ask", ask_id: "pask_short1", direction: "outgoing", peer_thread: PEER, peer_label: "Gateway work", question: "Which release does the rollout take?", blocking: true, asked_at: now - 40_000, wait_ms: 300_000, woke: false, state: "answered", answer: short("This one:"), answered_at: now - 6_000 },
  { kind: "peer_answer", ask_id: "pask_short2", peer_thread: PEER, peer_label: "Backoffice", arrival: "late", answer: short("The one before, for comparison:") },
  { kind: "consult", consult_id: "cst_00aa11bb22cc33df", model: "gpt-6.1-sol", harness: "codex", effort: "high", question: "Is that the right release?", blocking: true, state: "done", started_at: now - 74_000, duration_ms: 72_000, answer: short("Yes:") },
];
const PLACES = { reply: ".th .msgs .txb", question: ".th .msgs .peer:not(.lt)", "late-answer": ".th .msgs .peer.lt", "second-opinion": ".th .msgs .cns" };
const MSGS = `document.querySelector('.th .msgs')`;

const app = await openApp({ width: 1440, height: 900, hover: true, room: 40, ...(DIST ? { dist: resolve(DIST) } : {}) });
const shots = [];
let touched = false;
/** The screen, or `el` alone with 12px around it at twice its size. */
async function shot(file, el, screen = false) {
  const at = await app.run(`(() => { const box = (n) => { const r = n?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10) : null; }; const e = ${el}, b = (q) => e.matches('.cbk,[data-markdown=code-block]') ? e.querySelector(q) : e.querySelector('[data-markdown=code-block] ' + q); return { el: box(e), fenced: box(e.querySelector('[data-markdown=code-block]')), wrap: box(b('button.u-wrap')), copy: box(b('button.u-copy')) }; })()`);
  const [x, y, w, h] = at.el;
  const g = await app.send("Page.captureScreenshot", { format: "png", ...(screen ? {} : { clip: { x: Math.max(0, x - 12), y: Math.max(0, y - 12), width: w + 24, height: h + 24, scale: 2 } }) });
  writeFileSync(join(OUT, `${file}.png`), Buffer.from(g.data, "base64"));
  shots.push({ file: `${file}.png`, ...at });
}
const focus = async (el) => (await app.run(`(${el}.focus({ preventScroll: true, focusVisible: true }), true)`), await sleep(350));
const blur = async (el) => (await app.run(`(${el}.blur(), true)`), await sleep(250));
const click = async (el) => (await app.run(`(${el}.click(), ${el}.blur(), true)`), await sleep(400));
const centred = async (el) => (await app.run(`(${el}.scrollIntoView({ block: 'center' }), true)`), await sleep(450));

try {
  await app.until(`!!__pill.the().status?.member`, 30_000);
  const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
  const { id } = await ownThread(app, "Roll out the release");
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread: id, entries: [{ kind: "message", from: member, text: "Which release goes out, and is every host on it?" }, ...ENTRIES], every_ms: 3, chunk: 400 }) }).then((r) => r.json());
  if (!said.ok) throw new Error(`say: ${J(said)}`);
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
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app') && !!__pill.the().status?.member`, 30_000);
      // No output kept from the frame before: each starts with its command not run.
      await app.run(`(sessionStorage.clear(), __pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
      await app.until(`location.hash.includes(${J(id)}) && ${J(Object.values(PLACES))}.every((s) => !!document.querySelector(s + ' .cbk') && !!document.querySelector(s + ' [data-markdown=code-block] button.u-wrap')) && document.querySelectorAll('.th .msgs :is(.peer,.cns) [data-markdown=code-block] button.u-wrap').length === 6`, 30_000);
      await sleep(1_500);
      await app.run(`(() => { for (const b of document.querySelectorAll('.th .msgs :is(.peer-more,.cns-more)[aria-expanded=false]')) b.click(); return true; })()`);
      await sleep(600);
      for (const [place, where] of Object.entries(PLACES)) {
        const k = `document.querySelector(${J(`${where} .cbk`)})`, wrap = `${k}.querySelector('.cbhd .u-wrap')`, copy = `${k}.querySelector('.cbhd .u-copy')`;
        await centred(k);
        await shot(`${tag}-${place}-shell-rest`, k);
        await focus(wrap);
        await shot(`${tag}-${place}-shell-keyboard-wrap`, k);
        if (place === "reply" || place === "question") await shot(`${tag}-${place}-screen-keyboard-wrap`, k, true);
        await blur(wrap);
        await focus(copy);
        await shot(`${tag}-${place}-shell-keyboard-copy`, k);
        await blur(copy);
        await click(wrap);
        await shot(`${tag}-${place}-shell-wrap-on`, k);
        await focus(wrap);
        await shot(`${tag}-${place}-shell-wrap-on-keyboard`, k);
        await blur(wrap);
        await click(wrap);
        const run = `${k}.querySelector('.cbp')`;
        await focus(run);
        await shot(`${tag}-${place}-shell-keyboard-run`, k);
        await blur(run);
        if (place !== "reply") {
          // The whole card, its fenced block and its shell block both short of its width, Wrap off and on.
          const card = `document.querySelectorAll(${J(where)})[1]`, both = `[...${card}.querySelectorAll('button.u-wrap')]`;
          await centred(card);
          await shot(`${tag}-${place}-card-wrap-off`, card);
          await app.run(`(${both}.forEach((b) => { b.click(); b.blur(); }), true)`);
          await sleep(500);
          await shot(`${tag}-${place}-card-wrap-on`, card);
          await app.run(`(${both}.forEach((b) => { b.click(); b.blur(); }), true)`);
          await sleep(300);
        }
        await app.run(`(${k}.querySelector('.cbp').click(), true)`);
        await app.until(`${k}.querySelector('.jst')?.classList.contains('done')`, 20_000);
        await centred(k);
        await shot(`${tag}-${place}-shell-output`, k);
        const copied = `${k}.querySelector('.jos .ib')`;
        await focus(copied);
        await shot(`${tag}-${place}-shell-output-keyboard-copy`, k);
        await blur(copied);
        if (place === "reply") {
          await shot(`${tag}-${place}-screen-output`, k, true);
          const [none, long] = [1, 2].map((i) => `document.querySelectorAll(${J(`${where} .cbk`)})[${i}]`);
          await app.run(`(${none}.querySelector('.cbp').click(), true)`);
          await app.until(`!!${none}.querySelector('.jos .btn')`, 10_000);
          await app.run(`(${none}.querySelector('.jos .btn').click(), true)`);
          await app.until(`${none}.querySelector('.jst')?.classList.contains('stopped')`, 10_000);
          const silent = await app.run(`!${none}.querySelector('.jop')`);
          if (!silent) throw new Error(`${tag}: stopped before it printed: it had printed`);
          await centred(none);
          await shot(`${tag}-${place}-shell-output-none`, none);
          await app.run(`(${none}.querySelector('.cbp').click(), true)`);
          await app.until(`${none}.querySelector('.jo').dataset.state === 'running' && ${none}.querySelector('.jop')?.textContent.trim().split('\\n').length > 14`, 20_000);
          await centred(none);
          await shot(`${tag}-${place}-shell-output-running`, none);
          await focus(`${none}.querySelector('.jos .btn')`);
          await shot(`${tag}-${place}-shell-output-running-keyboard-stop`, none);
          await app.run(`(${none}.querySelector('.jos .btn').click(), true)`);
          await app.until(`${none}.querySelector('.jst')?.classList.contains('stopped')`, 10_000);
          await app.run(`(${long}.querySelector('.cbp').click(), true)`);
          await app.until(`${long}.querySelector('.jst')?.classList.contains('done')`, 20_000);
          await centred(long);
          await shot(`${tag}-${place}-shell-output-long`, long);
        }
      }
    }
  }
} finally {
  await app.close();
  writeFileSync(join(OUT, "shots.json"), J(shots, null, 2));
}
console.log(`shots: ${shots.length} taken`);
for (const s of shots) console.log(`${s.file} el=${s.el} fenced=${s.fenced} wrap=${s.wrap} copy=${s.copy}`);
