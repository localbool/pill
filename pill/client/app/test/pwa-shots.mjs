// Pictures of what the UI/PWA pass touches, for looking at by eye: home, a thread going back home on a phone, the
// first message sent, a reply that made files (its page drawn in the app's own view, its links, its thought titled),
// its work opened, a file opened as text and a PDF in Review. Phone (390), iPad (820, 1180) and wide (1440), Ink and
// Paper. Not a test.
// CHROME=… node test/pwa-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const notes = [];
const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const lampTurn = `[...document.querySelectorAll('.th .ag')].find((a) => a.querySelector('.fdv'))`;
// The file sheet's words, Pierre's code view's shadow roots included (as files-open.test.mjs reads them).
const sheetWords = `(() => { const f = document.querySelector('.fsx'); return f ? f.textContent + [...f.querySelectorAll('diffs-container')].map((c) => c.shadowRoot?.textContent ?? '').join('') : null; })()`;
const idle = (t) => `(() => { const r = __pill.the().row('thread', ${J(t)}); return r && r.state !== 'running' && !(r.queued ?? []).length; })()`;

for (const [width, height] of [[390, 844], [820, 1180], [1180, 820], [1440, 900]]) {
  const app = await openApp({ width, height });
  const phone = width <= 600;
  try {
    const shot = async (name, mode) => {
      await settle();
      await app.shot(join(out, `${name}-${mode}-${width}.png`));
    };
    const fresh = async (mode) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      await settle(400);
    };
    const open = async (t) => {
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(t)} } })`);
      await app.until(`!!document.querySelector('#th-title')`, 15_000);
    };
    // The lamp: a thread that made files, told once and pictured in both modes.
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Lamp", harness: "claude-code" }).answer`);
    const lamp = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(lamp)})`);
    await app.run(`__pill.the().send("thread.send", { thread: ${J(lamp)}, text: "Draw me a lamp" }).answer`);
    await app.until(idle(lamp), 45_000);

    for (const mode of ["ink", "paper"]) {
      await fresh(mode);
      await shot("home", mode);

      // The first message of a new thread: shown at once as sent, never as queued.
      const first = await app.run(`__pill.the().send("thread.create", { project: null, title: "First ${mode}", harness: "claude-code" }).answer`);
      const t = first.output.row.id;
      await app.until(`!!__pill.the().row('thread', ${J(t)})`);
      await open(t);
      await app.run(`(() => { const f = document.querySelector('form.comp:has(#msg)'); const ta = f.querySelector('#msg'); ta.value = 'Plan the launch'; ta.dispatchEvent(new Event('input', { bubbles: true })); f.requestSubmit(); return true; })()`);
      await settle(250);
      notes.push(`${mode} ${width} first send: ${J(await app.run(`({ sent: [...document.querySelectorAll('.th .me')].map((m) => m.className), queued: document.querySelectorAll('.th .qd, .th .queued').length })`))}`);
      await shot("first-send", mode);

      // The lamp's reply: the page in the app's own view, the links, the thought.
      await open(lamp);
      await app.until(`!!${lampTurn}`, 20_000);
      await app.run(`${lampTurn}.scrollIntoView({ block: 'start' })`);
      await settle(900);
      await shot("lamp-reply", mode);
      await app.run(`${lampTurn}.querySelector('.fold.wk')?.click()`);
      await app.until(`!!${lampTurn}.querySelector('.wl .alh')`);
      const rows = `[...${lampTurn}.querySelectorAll('.wl .alh')]`;
      await app.run(`${rows}.forEach((b) => b.getAttribute('aria-expanded') === 'false' && b.click())`);
      await settle(800);
      await app.run(`${lampTurn}.querySelector('.wl').scrollIntoView({ block: 'start' })`);
      await shot("work-open", mode);

      // A path written as code, opened as text; a PDF in Review.
      await app.run(`${lampTurn}.querySelector('code[data-file]').click()`);
      // Its words are in Pierre's code view, in its own shadow root, once that has loaded.
      await app.until(`(${sheetWords})?.includes('desk lamp')`, 15_000);
      await shot("file-sheet", mode);
      await app.run(`document.querySelector('.fsx button[aria-label="Close"]').click()`);
      await app.until(`!document.querySelector('.fsx')`);
      await app.run(`[...${lampTurn}.querySelectorAll('a[href^="#pill-file:"]')][1].click()`);
      await app.until(`!!document.querySelector('.rvx iframe.rvf')`, 15_000);
      await settle(1200);
      await shot("review-pdf", mode);
      await app.run(`document.querySelector('.rvh button[aria-label="Close"]').click()`);
      await app.until(`!document.querySelector('.rvx')`);

      // On a phone: back home from a thread, and nothing of the thread left on screen.
      if (phone) {
        await app.run(`history.back()`);
        await settle(900);
        notes.push(`${mode} ${width} back: ${J(await app.run(`[...document.querySelectorAll('.th, .main')].map((e) => ({ c: e.className, shown: getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0 }))`))}`);
        await shot("back-home", mode);
      }
      notes.push(`${mode} ${width} sideways: ${await app.run(`document.documentElement.scrollWidth - innerWidth`)}`);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
