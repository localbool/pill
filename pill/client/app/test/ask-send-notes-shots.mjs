// Pictures of "Send notes" (waves/active #18052) for looking at by eye (the 4-layer UI gate's layer 3): an ask's answer
// before and after the member leaves a note, on (a) a sign-off with a page block, (b) a choice recommending "Approve
// and lock it" with a page block, (c) a pinned file, inline and Expanded; on a desktop (1440 by 900), a tablet (834 by
// 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a screen that does not open is
// still shot, and named in manifest.json with what was missing, beside the buttons each picture shows.
//
//   CHROME=… node test/ask-send-notes-shots.mjs <folder>
//
// Writes <case>-<before|after|expanded>-<device>-<mode>.png and manifest.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "ask-send-notes-shots");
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
const V1 = "# Launch plan\n\nWe ship in the spring, with the whole team.\n\nThe budget is set at the start of the quarter.";
const idOf = (v, prefix) => J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1] ?? null;
/** The ask's answers as drawn: the answer bar's, and a pinned file's (inline and in a foot); the filled one marked. */
const ANSWERS = `[...document.querySelectorAll('.main.akv .akb .acts > button, .main.akv .akpin > .akp-answers > button, .dlv-host-foot .akp-answers > button')].map((b) => (b.classList.contains('pri') ? '*' : '') + b.textContent.trim())`;

/**
 * What the answer bar covers, in view: each question's heading, option, field and proof that the bar's box crosses
 * (none on any screen: the phone's bar ends the ask, #18505). Null when there is no bar.
 */
const OVERLAP = `(() => { const b = document.querySelector('.main.akv .akb'); if (!b) return null; const r = b.getBoundingClientRect(); const hit = []; for (const e of document.querySelectorAll('.main.akv :is(.akq-h, .aop-o, .akq .akf, .lge li, .akv-b, .akq-b > *)')) { if (b.contains(e)) continue; const x = e.getBoundingClientRect(); if (!x.width || !x.height || x.bottom <= 0 || x.top >= innerHeight) continue; if (x.bottom > r.top + 0.5 && x.top < r.bottom - 0.5 && x.right > r.left && x.left < r.right) hit.push((e.className || e.tagName).toString().slice(0, 40)); } return { position: getComputedStyle(b).position, gapBelow: Math.round(innerHeight - r.bottom), hit }; })()`;

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const project = app.world.projects[0];
  const routines = rows(app.hub, "routine");
  const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
  const ran = idOf(cmd(app.hub, "thread.create", { project, title: "Routine run, send notes shots", origin: { kind: "routine", routine: routine.id } }), "thr");
  const go = (screen, p = project) => app.run(`__pill.go({ project: ${J(p)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const shoot = async (file, missing) => {
    await sleep(500);
    await app.shot(join(out, file));
    const answers = await app.run(ANSWERS).catch(() => []);
    const overlap = await app.run(OVERLAP).catch(() => null);
    manifest.push({ file, answers, overlap, missing: missing || null });
    console.log(`${file}: ${J(answers)} overlap=${J(overlap)}${missing ? ` (missing: ${missing})` : ""}`);
  };
  /** The answers in view: a pinned file's, else the bar's. */
  const answersInView = () => app.run(`(() => { const a = document.querySelector('.main.akv .akpin > .akp-answers') ?? document.querySelector('.main.akv .akb'); a?.scrollIntoView({ block: 'end' }); return !!a; })()`);
  const page = (tag) => idOf(cmd(app.hub, "page.create", { project, title: `launch-plan ${tag}.md`, kind: "markdown", content: V1 }), "pag");
  const raise = (args) => {
    cmd(app.hub, "ask.raise", { thread: ran, ...args });
    return rows(app.hub, "ask").find((x) => x.title === args.title && x.state === "open")?.id ?? null;
  };
  /** A note on the page, as the hub keeps one; coming back to the app reads the page again. */
  const notePage = async (pg, body) => {
    cmd(app.hub, "note.add", { page: pg, kind: "text", body });
    await app.run(`window.dispatchEvent(new Event('focus'))`);
  };

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      const tag = `${device.name} ${mode.name}`;
      const at = `${device.name}-${mode.name}`;

      // (a) A sign-off with a page block.
      {
        const pg = page(`signoff ${tag}`);
        const ask = raise({ title: `Sign off the launch plan (${tag})`, context: "The plan, for you to sign off.", blocks: [{ kind: "page", page: pg }], parts: [{ kind: "sign_off", what: "The launch plan", proofs: [{ what: "The plan's review", version: "v1" }] }] });
        await go({ kind: "needs", ask });
        let missing = (await wait(`!!document.querySelector('.main.akv .akb .btn.pri') && !!document.querySelector('.main.akv .pgr .pgc')`)) ? null : "no answer bar or page";
        await answersInView();
        await shoot(`signoff-before-${at}.png`, missing);
        await notePage(pg, "Say which week.");
        missing = (await wait(`[...document.querySelectorAll('.main.akv .akb .btn.pri')].some((b) => b.textContent.trim() === 'Send notes')`)) ? null : "Send notes did not lead";
        await answersInView();
        await shoot(`signoff-after-${at}.png`, missing);
      }

      // (b) A choice recommending Approve and lock it, with a page block: two notes.
      {
        const pg = page(`choice ${tag}`);
        const ask = raise({
          title: `Lock the launch plan (${tag})`,
          context: "Lock it, or send it back.",
          blocks: [{ kind: "page", page: pg }],
          parts: [{ id: "lock", kind: "choice", question: "Lock it?", recommended: "approve", options: [{ id: "approve", label: "Approve and lock it", consequence: "No more changes." }, { id: "rework", label: "Rework it", consequence: "The agent takes it back." }] }],
        });
        await go({ kind: "needs", ask });
        let missing = (await wait(`!!document.querySelector('.main.akv .akb .btn.pri')`)) ? null : "no answer bar";
        await answersInView();
        await shoot(`choice-before-${at}.png`, missing);
        await notePage(pg, "Name the owner.");
        await notePage(pg, "Which week?");
        missing = (await wait(`[...document.querySelectorAll('.main.akv .akb .btn.pri')].some((b) => b.textContent.trim() === 'Send notes (2)')`)) ? null : "Send notes (2) did not lead";
        await answersInView();
        await shoot(`choice-after-${at}.png`, missing);
      }

      // (c) A pinned file: inline, then Expanded.
      {
        const w = seedDeliverables(app.hub);
        await go({ kind: "needs", ask: w.ask }, w.project);
        let missing = (await wait(`!!document.querySelector('.main.akv .akpin > .akp-answers .btn.pri')`, 30_000)) ? null : "no pinned answers";
        await answersInView();
        await shoot(`pin-before-${at}.png`, missing);
        cmd(app.hub, "deliverable.note_add", { deliverable: w.deliverable, revision: w.head, selector: { kind: "whole" }, body: "Round the totals.", send: false });
        cmd(app.hub, "deliverable.note_add", { deliverable: w.deliverable, revision: w.head, selector: { kind: "whole" }, body: "Label the Maghreb line.", send: false });
        await go({ kind: "needs" }, w.project);
        await sleep(400);
        await go({ kind: "needs", ask: w.ask }, w.project);
        missing = (await wait(`[...document.querySelectorAll('.main.akv .akpin > .akp-answers .btn.pri')].some((b) => b.textContent.trim().startsWith('Send notes'))`, 30_000)) ? null : "Send notes did not lead on the pin";
        await answersInView();
        await shoot(`pin-after-${at}.png`, missing);
        // Send notes may show from the hub's count before the file has loaded; its bar draws Expand only once it has.
        const expand = `document.querySelector('.main.akv .akpin :is(button[aria-label="Expand"], button[title="Expand"])')`;
        if (await wait(`!!${expand}`, 30_000)) {
          await app.run(`(${expand}.click(), true)`);
          missing = (await wait(`!!document.querySelector('.dlv-host-foot .akp-answers .btn.pri')`)) ? null : "Expanded shows no answers in its foot";
        } else missing = "no Expand on the pinned file";
        await shoot(`pin-expanded-${at}.png`, missing);
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(400);
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]"));
  writeFileSync(join(out, "manifest.json"), J({ shots: manifest, errors }, null, 2));
  console.log(`${manifest.length} pictures, ${manifest.filter((m) => m.missing).length} with something missing, ${errors.length} console errors`);
} finally {
  await app.close();
}
