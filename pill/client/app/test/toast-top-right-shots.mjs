// Pictures for the UI quality gate: an ask answered in the real app ("Chose “Approve and merge”"), the next ask open
// under its toast, which stays top right (on the phone, across the top under the bar); then the same in Quick review, its
// second answer just given (not on the phone, whose bar stands over the toast). Desktop 1440x900 with a mouse;
// an iPad on its side (1194x834) and upright (834x1194) with a finger and a 24px status bar; the phone (390x844) with a
// finger; each in Dark and Light. Where the toast stands is measured beside each picture; one out of its place exits 1.
//
//   CHROME=/path/to/chrome node test/toast-top-right-shots.mjs <folder>

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "toast-top-right-shots");
mkdirSync(out, { recursive: true });

const VIEWS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "ipad-landscape", width: 1194, height: 834, touch: true, safe: 24 },
  { name: "ipad-portrait", width: 834, height: 1194, touch: true, safe: 24 },
  { name: "phone", width: 390, height: 844, touch: true },
];
const WHY = [
  "The release branch is green on every suite and the reviewer signed it off with nothing left to fix. Merging now puts it in tonight's build.",
  "What changes for people: toasts stay in the corner, the Inbox opens on the ask you left, and Files remembers its folder. Nothing in the database moves, so it can be rolled back from the release page.",
  "What was checked: the unit suites, the browser suites on a desktop, a tablet and a phone, and a walk through the app in Dark and Light.",
  "If it waits: the next build is tomorrow at 18:00, and two fixes that build on this one wait with it.",
].join("\n\n");
const PART = {
  id: "go",
  kind: "choice",
  question: "How should this go out?",
  options: [
    { id: "merge", label: "Approve and merge", consequence: "In tonight's build." },
    { id: "hold", label: "Hold for tomorrow", consequence: "The next build, at 18:00." },
  ],
  recommended: "merge",
};
const LIST = ".main :is(.akrl, .mbi-l) > li[data-ask-id]";
const TOAST = `document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-card')`;
const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;

let bad = 0;
for (const { name, width, height, touch = false, safe = 0 } of VIEWS) {
  const app = await openApp({ width, height, hover: !touch });
  try {
    if (touch) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    }
    if (safe) await app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: safe, topMax: safe, left: 0, leftMax: 0, right: 0, rightMax: 0, bottom: 20, bottomMax: 20 } });
    for (const mode of ["ink", "paper"]) {
      const tag = `${name}-${width}x${height}-${mode === "ink" ? "dark" : "light"}`;
      const project = mode === "ink" ? "Larkspur" : "Juniper";
      cmd(app.hub, "project.create", { name: project });
      const pid = rows(app.hub, "project").find((p) => p.name === project).id;
      cmd(app.hub, "thread.create", { project: pid, title: "Release train", harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.project === pid && t.title === "Release train").id;
      for (const title of ["Merge the toast fix", "Merge the Inbox fix", "Merge the Files fix"]) cmd(app.hub, "ask.raise", { thread, title, context: WHY, parts: [PART] }, thread);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/p/${pid}/needs` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.querySelectorAll(${J(LIST)}).length >= 3`, 30_000);

      // Answered as a person does: opened from the list, the option picked, the answer bar's filled button.
      const first = await app.run(`document.querySelector(${J(LIST)}).dataset.askId`);
      await app.run(`(document.querySelector(${J(`${LIST} > .ar`)}).click(), true)`);
      await app.until(`!!${view(first)}?.querySelector('.aop .aop-o')`, 20_000);
      await sleep(900);
      await app.run(`(${view(first)}.querySelector('.aop .aop-o > input').click(), true)`);
      await sleep(300);
      await app.run(`(${view(first)}.querySelector('.akb .btn.pri').click(), true)`);
      await app.until(`!!${TOAST} && !!document.querySelector(${J(`.main.akv[data-ask]:not([data-ask="${first}"]) .aop-o`)})`, 15_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await sleep(700);
      const at = await app.run(`(() => { const r = ${TOAST}.getBoundingClientRect(); const root = document.documentElement; return { words: ${TOAST}.innerText.replace(/\\s+/g, ' '), top: r.top, right: innerWidth - r.right, left: r.left, w: r.width, h: r.height, bar: parseFloat(getComputedStyle(root).getPropertyValue('--u-bar')), safe: getComputedStyle(root).getPropertyValue('--u-safe-t'), at: root.dataset.uAt, coarse: matchMedia('(pointer: coarse)').matches }; })()`);
      const [top, side] = at.at === "phone" ? [12 + at.bar + 8, 12] : [14 + safe, 16];
      const ok = at.words.includes("Approve and merge") && at.coarse === touch && Math.abs(at.top - top) <= 1 && Math.abs(at.right - side) <= 1;
      if (!ok) bad++;
      await app.shot(join(out, `toast-top-right-${tag}.png`));
      console.log(`SHOT ${ok ? "ok" : "BAD"} ${tag} ${J(at)}`);
      if (at.at === "phone") continue;

      // Quick review: six asks, two answered, the toast of the second up.
      for (const title of ["Merge the search fix", "Merge the login fix", "Merge the sidebar fix", "Merge the upload fix"]) cmd(app.hub, "ask.raise", { thread, title, context: WHY, parts: [PART] }, thread);
      await app.run(`(document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-x')?.click(), true)`);
      await app.run(`__pill.go({ project: ${J(pid)}, screen: { kind: "needs" } })`);
      await app.until(`document.querySelectorAll(${J(LIST)}).length >= 6 && !!document.querySelector('.main.akn .rq-go')`, 20_000);
      await app.run(`(document.querySelector('.main.akn .rq-go').click(), true)`);
      const SHOWN = `(document.querySelector('.main.akv[data-review-queue]')?.dataset.ask ?? null)`;
      for (let i = 0; i < 2; i++) {
        await app.until(`!!${SHOWN} && !!document.querySelector('.main.akv[data-review-queue] .akb .btn.pri')`, 20_000);
        const was = await app.run(SHOWN);
        await app.until(`__pillFocus.pressCounts('ask:' + ${J(was)}, performance.now())`, 10_000);
        await app.run(`(document.querySelector('.main.akv[data-review-queue] .aop .aop-o > input').click(), true)`);
        await sleep(300);
        await app.run(`(document.querySelector('.main.akv[data-review-queue] .akb .btn.pri').click(), true)`);
        await app.until(`!!${SHOWN} && ${SHOWN} !== ${J(was)} && !!${TOAST}`, 15_000);
      }
      await sleep(700);
      const bar = await app.run(`(() => { const c = ${TOAST}.getBoundingClientRect(); return { toast: Math.round(c.left), pos: document.querySelector('.main.akv .rq-pos').textContent, bar: [...document.querySelectorAll('.main.akv .akv-nav button')].map((b) => { const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { is: b.getAttribute('aria-label') || b.textContent.trim(), snooze: b.matches('.rq-snz'), left: Math.round(r.left), right: Math.round(r.right), clear: r.right <= c.left && !!e && b.contains(e) }; }) }; })()`);
      // On an iPad upright the count and Snooze lie under the toast: pictured as they are. Every other control is clear, there too.
      const held = bar.bar.length === 4 && bar.bar.every((b) => b.clear || (name === "ipad-portrait" && b.snooze));
      if (!held) bad++;
      await app.shot(join(out, `toast-quick-review-${tag}.png`));
      console.log(`SHOT ${held ? "ok" : "BAD"} quick-review ${tag} ${J(bar)}`);
    }
  } catch (e) {
    bad++;
    console.log(`SHOT BAD ${name}: ${String(e?.stack ?? e).slice(0, 900)}`);
  } finally {
    await app.close();
  }
}
process.exit(bad ? 1 : 0);
