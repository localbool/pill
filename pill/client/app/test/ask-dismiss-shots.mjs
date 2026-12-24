// The Dismiss ask window for the UI gate's visual pass: Desktop (1440x900, a mouse), Tablet (834x1194, a finger) and
// Phone (390x844, a finger), in Ink and Paper, each with the window open on an ordinary ask, on a blocking one, with a
// note typed, and on a Settled row's ask (its thread archived). Not a test (`ask-dismiss.test.mjs` is):
//
//   CHROME=… node test/ask-dismiss-shots.mjs <folder> [--dist <built app>]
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
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "ask-dismiss-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, a) => JSON.parse(execFileSync(HUB, ["cmd", name, J(a), "--data", hub]).toString());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTEXT = "The spring launch needs a venue and a name before Friday, when the events team closes bookings.";

function discussion(hub, project, title) {
  cmd(hub, "thread.create", { project, title, harness: "claude-code" });
  return rows(hub, "thread").find((t) => t.project === project && t.title === title).id;
}
function raise(hub, thread, title, blocking) {
  cmd(hub, "ask.raise", {
    thread,
    title,
    context: CONTEXT,
    blocking,
    parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", options: [{ id: "fri", label: "Friday", consequence: "Before the weekend." }, { id: "mon", label: "Monday", consequence: "A quieter start." }], recommended: "fri" }],
  });
  return rows(hub, "ask").find((a) => a.title === title).id;
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const DIALOG = `document.querySelector('.akd')`;
const OPEN = `(() => { const d = ${DIALOG}; return !!d && !!d.querySelector('.akd-keep') && d.getBoundingClientRect().height > 0; })()`;
const MEASURE = `(() => { const d = ${DIALOG}; const r = d.getBoundingClientRect(); const k = d.querySelector('.akd-keep').getBoundingClientRect(); const g = d.querySelector('.akd-go').getBoundingClientRect(); return {
  pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
  box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
  inside: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
  keep: [Math.round(k.width), Math.round(k.height)],
  go: [Math.round(g.width), Math.round(g.height)],
  overlap: !(k.right <= g.left || g.right <= k.left || k.bottom <= g.top || g.bottom <= k.top),
  line: d.querySelector('.akd-q')?.textContent.trim(),
  hint: d.querySelector('.akd-h')?.textContent.trim(),
  counter: !!d.querySelector('.akd-c'),
  field: (() => { const t = d.querySelector('textarea').getBoundingClientRect(); return [Math.round(t.width), Math.round(t.height)]; })(),
  fieldScrolls: (() => { const t = d.querySelector('textarea'); return t.scrollHeight > t.clientHeight + 1; })(),
  fieldBounded: d.querySelector('textarea').getBoundingClientRect().height <= innerHeight * 0.5,
  fieldWide: (() => { const t = d.querySelector('textarea'); return t.scrollWidth <= t.clientWidth + 1; })(),
  page: document.documentElement.scrollWidth <= innerWidth + 1,
}; })()`;

const taken = [];
const missed = [];
const notes = [];

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, dist });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    const project = app.world.projects[0];
    const thread = discussion(app.hub, project, `Launch planning (${view})`);
    const ordinary = raise(app.hub, thread, `Pick the release day (${view})`, false);
    const blocking = raise(app.hub, thread, `Pick the release day (${view}, blocking)`, true);
    const gone = discussion(app.hub, project, `Launch planning (${view}, settled)`);
    const settled = raise(app.hub, gone, `Pick the release day (${view}, settled)`, false);
    cmd(app.hub, "thread.archive", { thread: gone });
    // Opened as More opens it, with what the ask's screen would say: who asked, its case.
    const cases = [
      ["ordinary", ordinary, { asker: "Hive", blocking: false, settled: false }, ""],
      ["blocking", blocking, { asker: "Hive", blocking: true, settled: false }, ""],
      // Raised for a running agent mid-turn: the longest line.
      ["midturn", blocking, { asker: "Hive", blocking: true, settled: false, midTurn: true }, ""],
      ["note", ordinary, { asker: "Hive", blocking: false, settled: false }, "We ship whenever the venue is ready."],
      // A note of any length (#37386): many paragraphs past 25,000 characters, a long link in each.
      ["long-note", ordinary, { asker: "Hive", blocking: false, settled: false }, Array.from({ length: 220 }, (_, i) => `Paragraph ${i}: the venue moved, so this no longer applies; see https://example.com/venues/${"v".repeat(48)}/${i}`).join("\n\n")],
      ["settled", settled, { asker: "Hive", blocking: false, settled: true }, ""],
    ];
    for (const mode of ["ink", "paper"]) {
      for (const [name, ask, d, note] of cases) {
        const tag = `dismiss-ask-${name}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
        try {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/p/${project}/needs/${ask}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
          await app.until(`!!document.querySelector(${J(`.main.akv[data-ask="${ask}"]`)})`, 20_000);
          await app.run(`document.fonts.ready.then(() => true)`);
          await app.run(`(__pillDismiss.openDismiss({ ask: ${J(ask)}, ...${J(d)}, from: null }), true)`);
          await app.until(OPEN, 10_000);
          if (note) {
            await app.run(`(() => { const t = ${DIALOG}.querySelector('textarea'); t.focus(); return true; })()`);
            await app.send("Input.insertText", { text: note });
            await app.until(`${DIALOG}.querySelector('textarea').value === ${J(note)}`, 15_000);
          }
          await wait(400);
          const file = join(out, `${tag}.png`);
          await app.shot(file);
          taken.push(file);
          const m = await app.run(MEASURE);
          notes.push({ shot: tag, ...m });
          if (!m.inside) missed.push(`${tag}: the window runs off the screen ${J(m.box)}`);
          if (m.overlap) missed.push(`${tag}: Keep ask and Dismiss ask overlap`);
          if (finger && (m.keep[1] < 44 || m.go[1] < 44)) missed.push(`${tag}: a button under 44px tall for a finger ${J({ keep: m.keep, go: m.go })}`);
          if (m.counter) missed.push(`${tag}: a note counter is drawn`);
          if (!m.fieldWide || !m.page) missed.push(`${tag}: the note runs past its field or the page ${J({ fieldWide: m.fieldWide, page: m.page })}`);
          if (note.length > 1000 && (!m.fieldScrolls || !m.fieldBounded)) missed.push(`${tag}: a long note is not bounded with its own scroll ${J(m.field)}`);
          await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          await app.until(`!${OPEN}`, 10_000);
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
