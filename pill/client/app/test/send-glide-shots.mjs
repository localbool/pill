#!/usr/bin/env node
// What a message just sent waits on, and where a Send and Jump to latest come to rest (UI Quality Gate, layer 3), on the
// running app (a real hub, the built client): Desktop 1440x900, Tablet 834x1194 and Phone 390x844 (a finger), in Ink and
// Paper: the moment after Send, the head alone saying `Sending` (the page's clock is held in it, as a picture takes longer
// than the moment lasts), `Sending`, `Reconnecting · Sending`, `Waiting to send` (down for more than 20 s, the app's own
// Offline bar over it; on the phone with a long machine name too) and `Starting`, the head saying the same each time. The
// hub is paused for the lines it would answer at once, and what it says next is let in a message at a time for `Starting`,
// so each is the app's own drawing of a real state.
//
//   CHROME=/path/to/chrome node test/send-glide-shots.mjs --out /tmp/send-glide

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, openApp, rows } from "./browser.mjs";
import { hubPid } from "./hub-pid.mjs";
import { HEAD, JUMP, LINE_BACK, LINE_SAYS, MSGS, STATE, chromePage, longThread, openAt, readUp, sleep } from "./send-glide-fixture.mjs";

const J = JSON.stringify;
const argv = process.argv.slice(2);
const OUT = resolve(argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "/tmp/send-glide");
mkdirSync(OUT, { recursive: true });
/** `--only phone,phone-long-name`: those alone. */
const ONLY = argv.includes("--only") ? argv[argv.indexOf("--only") + 1].split(",") : [];
/** A machine's name as long as people give them. */
const LONG_NAME = "Operations MacBook Pro in the server room";
const SIZES = [
  ["desktop", { width: 1440, height: 900 }],
  ["tablet", { width: 834, height: 1194, finger: true }],
  ["phone", { width: 390, height: 844, finger: true }],
  ["phone-long-name", { width: 390, height: 844, finger: true }],
];
const ASK = "show me the times";
const SEND = ".th .sendc .snd";
/** The page's clock (`Date.now`) held where it is, so the moment after Send lasts; `HELD_OFF`: let go. */
const HELD = `(() => { const real = Date.now, at = real.call(Date); Date.now = () => at; window.__letGo = () => { Date.now = real; return true; }; return true; })()`;
const HELD_OFF = `window.__letGo()`;
/** What the hub says kept, then let in one message at a time until the hub has the message and no turn of it runs. */
const KEEP = `(() => { const p = __pill.the(); const take = Object.getPrototypeOf(p).receive; window.__kept = []; p.receive = (m) => void window.__kept.push(m); window.__one = () => window.__kept.length ? (take.call(p, window.__kept.shift()), true) : false; window.__free = () => { delete p.receive; while (window.__kept.length) take.call(p, window.__kept.shift()); return true; }; return true; })()`;

const app = await openApp({ width: 1440, height: 900, hover: true, room: 40 });
const page = chromePage(app);
const manifest = [];
try {
  const pid = hubPid(app.hub);
  for (const [name, size] of SIZES.filter((s) => !ONLY.length || ONLY.includes(s[0])))
    for (const mode of ["ink", "paper"]) {
      const longName = name === "phone-long-name";
      if (longName && mode === "ink") {
        const at = rows(app.hub, "node").find((q) => q.name === "Studio server");
        const named = cmd(app.hub, "node.rename", { node: at.id, name: LONG_NAME });
        if (named?.ok === false) throw new Error(`the machine was not renamed: ${J(named)}`);
      }
      const shot = async (what) => {
        const file = `${what}-${name}-${mode}.png`;
        await page.shot(join(OUT, file));
        const s = await page.run(STATE(ASK));
        manifest.push({ file, ...s });
        // The head's word and the machine beside it: neither cut into the other, nor past the screen.
        const head = await page.run(`(() => { const w = document.querySelector('.th .th-word'), r = w.getBoundingClientRect(), n = (w.nextElementSibling ?? w.parentElement.nextElementSibling)?.getBoundingClientRect(); return { word: w.textContent.trim(), right: Math.round(r.right), next: n && Math.round(n.left), nextRight: n && Math.round(n.right), whole: w.scrollWidth <= w.clientWidth + 1, head: Math.round(document.querySelector('.th .thh').getBoundingClientRect().height), says: document.querySelector('.th .th-q').innerText.replace(/\\s+/g, ' '), screen: innerWidth, wide: document.documentElement.scrollWidth }; })()`);
        Object.assign(head, await page.run(HEAD("Reconnecting")));
        manifest.at(-1).headBox = head;
        console.log(J({ file, says: s.says, head, bar: s.bar, me: s.me, gap: s.gap, anchor: s.anchor, jump: s.jump }));
      };
      let id = await longThread(app, "Release night");
      await page.size(size, mode);
      await openAt(page, id);
      await readUp(page, size.height * 1.5);
      let paused = true;
      process.kill(pid, "SIGSTOP");
      try {
        await page.type(ASK);
        await page.run(HELD);
        await page.press(SEND);
        await page.until(`${STATE(ASK)}.anchor === 'anchored'`, 10_000);
        await sleep(400);
        const s = await page.run(STATE(ASK));
        if (s.head !== "Sending" || s.says !== null) throw new Error(`${name} ${mode}: just sent, the head alone says so: ${J(s)}`);
        await shot("a0-just-sent");
        await page.run(HELD_OFF);
        await page.until(`${STATE(ASK)}.kind === 'sending' && ${STATE(ASK)}.anchor === 'anchored'`, 10_000);
        await sleep(400);
        await shot("a1-sending");
        const down = Date.now();
        await page.run(LINE_SAYS("dialling"));
        await page.until(`${STATE(ASK)}.says?.startsWith('Reconnecting')`, 5_000);
        await sleep(400);
        await shot("b2-reconnecting");
        await page.until(`${STATE(ASK)}.kind === 'unsent' && ${STATE(ASK)}.bar`, 30_000);
        await sleep(Math.max(600, 22_000 - (Date.now() - down)));
        await shot("b1-offline");
        await page.run(LINE_BACK);
        if (longName) {
          paused = false;
          process.kill(pid, "SIGCONT");
          continue;
        }
        // The hub often tells of the message and its turn at once: tried again, on a thread of its own each time.
        let at = id;
        for (let tries = 1; ; tries++) {
          await page.run(KEEP);
          paused = false;
          process.kill(pid, "SIGCONT");
          let kind = "sending";
          for (let i = 0; i < 400 && (kind === "sending" || kind === "unsent"); i++) {
            await page.run(`(window.__one(), true)`);
            await sleep(20);
            kind = (await page.run(STATE(ASK))).kind;
          }
          if (kind === "starting") {
            await sleep(200);
            await shot("a2-starting");
          }
          await page.run(`window.__free()`);
          if (kind === "starting") break;
          if (tries === 6) throw new Error(`${name} ${mode}: Starting never told apart from its turn`);
          at = await longThread(app, "Release night");
          await openAt(page, at);
          paused = true;
          process.kill(pid, "SIGSTOP");
          await page.type(ASK);
          await page.press(SEND);
          await page.until(`${STATE(ASK)}.kind === 'sending' && ${STATE(ASK)}.anchor === 'anchored'`, 10_000);
        }
        id = at;
      } finally {
        if (paused) process.kill(pid, "SIGCONT");
      }
      await page.until(`!['running', 'queued'].includes(__pill.the().row('thread', ${J(id)})?.state) && !${STATE(ASK)}.kind`, 60_000);
      await sleep(1_200);
      await shot("c1-sent-at-rest");
      await readUp(page, size.height * 1.5);
      await page.press(JUMP);
      await page.until(`(() => { const s = ${MSGS}; return s.scrollHeight - s.clientHeight - s.scrollTop <= 1 && !document.querySelector(${J(JUMP)}); })()`, 10_000);
      await sleep(600);
      await shot("c3-jumped-to-latest");
    }
} finally {
  writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
  await app.close();
}
