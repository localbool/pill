// Pictures of the message action rows (message-actions.css) for the 4-Layer UI gate's visual audit, with their measured
// geometry beside them (message-actions-geometry.mjs): a thread with two finished turns and an edited message, at
// desktop 1440x900 with a mouse, iPad 1376x1032 and 834x1194 and phone 390x844 with a finger, and the iPad landscape
// with a trackpad (a coarse first pointer that hovers), each in Dark and Light: the last reply over the composer, its
// Copy and its Fork hovered (a mouse or a trackpad), the earlier reply over a system row at rest and hovered, the
// member's bubble at rest and hovered, the versioned row, and a typed message over a dictated one; and a thread whose
// replies end in work (no words, Fork alone): the last one's run opened, its Fork hovered (a mouse or a trackpad) or as
// a finger sees it, and an earlier lone action's row hovered, its Fork in the column of the work's marks. Not a test: a
// step that fails is noted, and its picture taken as the screen stands.
// CHROME=… node test/message-actions-shots.mjs <folder> [--dist <built app>] [--views a,b] [--work] [--themes dark]
// `--home`: only the pictures of a Home thread whose turns wear the assistant's picture, its last turn at work: an earlier
// reply's row over the running turn's picture, after words and after work, and that turn's header beside a finished one's.
// `--project`: the same of a project's thread, whose turns wear their harness's mark.
// `--work`: only the pictures of work (a before-and-after pair from two builds: `--dist`). `--themes`: only these.
// `--density compact|comfortable`, with `--home` or `--project`: the thread at that density (its hub made to offer Appearance).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { SIG } from "./dictation-inputs-lib.mjs";
import { ADD_SYS_ROW, GEOMETRY_EXPR, HEAD_EXPR, HIDE_BETWEEN, MARK_UNDER_EXPR, OPEN_WORK, TO_END, TRACKPAD_FLAGS, VIEWS, WORK_ALIGN_EXPR, bringIn, byKey, drawTurn, homeTurns, projectTurns, setView } from "./message-actions-geometry.mjs";
import { ONE_ACTION_ASK, WORK_ONLY_ASK } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const out = resolve(process.argv[2] ?? "message-actions-shots");
const at = process.argv.indexOf("--dist");
const dist = at > 0 ? resolve(process.argv[at + 1]) : "";
// `--views a,b`: only these. Left out, every view: the mouse's and the finger's here, then the iPad with its trackpad in
// a run of its own (its pointer is said at Chrome's launch, TRACKPAD_FLAGS), its numbers and notes added to these.
const vat = process.argv.indexOf("--views");
const only = vat > 0 ? process.argv[vat + 1].split(",") : null;
const views = VIEWS.filter((v) => (only ? only.includes(v.name) : !v.trackpad));
const pad = views.some((v) => v.trackpad);
if (pad && views.some((v) => !v.trackpad)) throw new Error("the trackpad's views run in a Chrome of their own: name them alone in --views");
const workOnly = process.argv.includes("--work");
// Which thread's marks: a Home thread's picture, a project's thread's plain mark, or neither (the rows' own pictures).
const marks = ["home", "project"].find((k) => process.argv.includes(`--${k}`)) ?? "";
const tat = process.argv.indexOf("--themes");
const themes = tat > 0 ? process.argv[tat + 1].split(",") : ["dark", "light"];
const dat = process.argv.indexOf("--density");
const density = dat > 0 ? process.argv[dat + 1] : "";
if (density && !marks) throw new Error("--density goes with --home or --project");
if (density) process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "appearance_customization" });
mkdirSync(out, { recursive: true });
const notes = [];
const geometry = {};
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const app = await openApp(pad ? { chrome: TRACKPAD_FLAGS, dist } : { hover: true, dist });
const hub = app.hub;
if (marks) await markShots();
const made = (r) => r.result.output.row.id;
const thread = made(cmd(hub, "thread.create", { title: "Gateway address fix", harness: "claude-code" }));
const go = () => app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
cmd(hub, "thread.send", { thread, text: "Fix the logged client address" });
await go();
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 1`, 120_000);
cmd(hub, "thread.send", { thread, text: "Now check the request log on dev" });
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 120_000);
// A second thread whose message is edited: the versioned row (`2 of 2`).
const edited = made(cmd(hub, "thread.create", { title: "Release notes plan", harness: "claude-code" }));
cmd(hub, "thread.send", { thread: edited, text: "Draft the release notes" });
await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(edited)} } })`);
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 1`, 120_000);
const seq = JSON.parse(execFileSync(HUB, ["get", "transcript", J({ thread: edited, after: 0, limit: 500 }), "--data", hub]).toString()).result.find((p) => p.entry?.kind === "message" && p.entry?.from?.kind === "member").seq;
cmd(hub, "thread.edit", { thread: edited, message: seq, text: "Draft the release notes, three lines at most" });
await app.until(`!!document.querySelector('.th .vsw')`, 120_000);
// A third thread: a typed message, then two dictated ones (a sentence and a single word, the shortest bubble), each with
// its mark in its bubble and a typed message's row under it, so one picture holds both.
const spoken = made(cmd(hub, "thread.create", { title: "Release notes job", harness: "claude-code" }));
cmd(hub, "thread.send", { thread: spoken, text: "Look at why the release notes job keeps timing out" });
await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(spoken)} } })`);
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 1`, 120_000);
cmd(hub, "thread.send", { thread: spoken, text: `Then fix the retry so it backs off\n\n${SIG}` });
// The sentence's own reply first: sent back to back, the word would fold into the sentence's running turn (a steer),
// leaving two replies where the wait below wants three.
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 120_000);
cmd(hub, "thread.send", { thread: spoken, text: `Yes\n\n${SIG}` });
const DICT = `document.querySelectorAll('.th .msgs > article.me > .me-b > .me-b-dict .me-dict')`;
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 3 && ${DICT}.length >= 2`, 180_000);
// A thread whose replies end in work, with no words (each row Fork alone): one action alone, then a run of a thought and
// two actions, the thread's last reply (as the owner's screenshot has it).
const work = made(cmd(hub, "thread.create", { title: "Gateway work", harness: "claude-code" }));
const goWork = () => app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(work)} } })`);
cmd(hub, "thread.send", { thread: work, text: `${ONE_ACTION_ASK}: the gateway's config` });
await goWork();
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 1`, 120_000);
cmd(hub, "thread.send", { thread: work, text: `${WORK_ONLY_ASK}: a request through it` });
await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 120_000);

const move = async (sel) => {
  const p = await app.run(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!p) throw new Error(`nothing at ${sel}`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
};
function away() {
  return app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
}
async function shot(name, prepare) {
  try {
    await prepare();
    await wait(450);
  } catch (e) {
    notes.push(`${name}: ${e.message.slice(0, 300)}`);
  }
  const file = join(out, `${name}.png`);
  await app.shot(file);
  console.log(`shot ${file}`);
}
async function toEnd() {
  for (let i = 0; i < 6; i++) (await app.run(TO_END), await wait(200));
}
const lastIcon = (cls) => `[...document.querySelectorAll('.th .ag')].at(-1)?.querySelector('.ag-tl ${cls} svg')`;

for (const view of views) {
  await setView(app, view, { trackpad: !!view.trackpad });
  const hovers = !view.touch || view.trackpad;
  for (const theme of themes) {
    const tag = `${view.name}-${theme}`;
    await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), location.reload(), true)`);
    await wait(800);
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    if (theme === "dark") geometry[view.name] ??= {};
    if (!workOnly) await rows(view, theme, tag, hovers);
    await workShots(view, theme, tag, hovers);
  }
}

/** A Home or a project's thread's pictures (`--home`, `--project`), then the end of the run: the trackpad's in a run of their own, as below. */
async function markShots() {
  const mark = marks === "home" ? ".aav > img" : ".pg";
  const keys = await (marks === "home" ? homeTurns : projectTurns)(app, (name, args) => cmd(hub, name, args));
  if (density) await app.run(`(localStorage.setItem('pill.appearance.device', ${J(J({ density }))}), true)`);
  for (const view of views) {
    await setView(app, view, { trackpad: !!view.trackpad });
    const hovers = !view.touch || view.trackpad;
    geometry[view.name] = {};
    for (const theme of themes)
      for (const from of ["text", "work"]) {
        const T = byKey(keys[from]);
        await shot(`${view.name}-${theme}-${marks}-${from}-over-running`, async () => {
          await away();
          await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), location.reload(), true)`);
          await wait(800);
          await app.until(`typeof __pill !== 'undefined' && !!${byKey(keys.live)}?.querySelector(':scope > .hd > ${mark}') && (document.documentElement.dataset.uDensity ?? '') === ${J(density)}`, 30_000);
          await toEnd();
          if (!(await drawTurn(app, keys[from]))) throw new Error("the earlier reply is not drawn");
          await app.run(HIDE_BETWEEN(keys[from], keys.live));
          if (!(await bringIn(app, `(${T}).querySelector(':scope > .ag-tl')`))) throw new Error("its row is not on screen");
          if (hovers) {
            const p = await app.run(`(() => { const r = (${T}).querySelector(':scope > .ag-tl').previousElementSibling.getBoundingClientRect(); return { x: r.left + 40, y: r.bottom - 10 }; })()`);
            await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
          }
          geometry[view.name][from] = { row: await app.run(MARK_UNDER_EXPR(T)), running: await app.run(HEAD_EXPR(byKey(keys.live))) };
        });
        // The same, close: the row and the picture under it, twice their size.
        const c = await app.run(`(() => { const r = ${byKey(keys.live)}.getBoundingClientRect(); return { x: Math.max(0, r.left - 24), y: Math.max(0, r.top - 90) }; })()`).catch(() => null);
        if (c) {
          const g = await app.send("Page.captureScreenshot", { format: "png", clip: { ...c, width: 360, height: 190, scale: 2 } });
          writeFileSync(join(out, `${view.name}-${theme}-${marks}-${from}-close.png`), Buffer.from(g.data, "base64"));
        }
      }
  }
  await finish();
}

/** The work thread's pictures: its last reply's run opened, its Fork hovered or as a finger sees it; an earlier lone action's row hovered. */
async function workShots(view, theme, tag, hovers) {
  const reply = (i) => `[...document.querySelectorAll('.th .msgs > article.ag')].at(${i})`;
  await shot(`${tag}-07-work-opened-fork`, async () => {
    await away();
    await goWork();
    await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 30_000);
    await wait(400);
    if (!(await app.run(OPEN_WORK(-1)))) throw new Error("the last reply has no work block");
    await wait(300);
    await toEnd();
    if (hovers) {
      await move(`${reply(-1)}.querySelector(':scope > .btw .alh')`);
      await wait(200);
      await move(`${reply(-1)}.querySelector(':scope > .ag-tl > .ma-fork svg')`);
    }
  });
  if (theme === "dark") geometry[view.name].work = { last: await app.run(WORK_ALIGN_EXPR(-1)).catch((e) => String(e.message).slice(0, 300)) };
  await shot(`${tag}-08-work-earlier-one`, async () => {
    await away();
    await app.run(`${reply(-2)}.querySelector(':scope > .ag-tl').scrollIntoView({ block: 'center' })`);
    await wait(300);
    if (hovers) {
      await move(`${reply(-2)}.querySelector(':scope > .btw .alh')`);
      await wait(200);
      await move(`${reply(-2)}.querySelector(':scope > .ag-tl > .ma-fork svg')`);
    }
  });
  if (theme === "dark") geometry[view.name].work.earlierOne = await app.run(WORK_ALIGN_EXPR(-2)).catch((e) => String(e.message).slice(0, 300));
}

/** The first thread's pictures (and the versioned one's): the rows as they were before work was drawn. */
async function rows(view, theme, tag, hovers) {
  await go();
  await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 30_000);

  await shot(`${tag}-01-last-reply`, async () => {
    await away();
    await toEnd();
    // A mouse sees the row once the turn is hovered: the pointer on the turn's words, not on an icon.
    if (hovers) await move(`[...document.querySelectorAll('.th .ag')].at(-1).querySelector(':scope>.txb:last-of-type p:last-of-type') ?? [...document.querySelectorAll('.th .ag')].at(-1)`);
  });
  if (theme === "dark") geometry[view.name].end = await app.run(GEOMETRY_EXPR).catch((e) => String(e.message).slice(0, 300));
  if (hovers) {
    await shot(`${tag}-02-copy-hovered`, () => move(lastIcon(".ma-copy")));
    await shot(`${tag}-03-fork-hovered`, () => move(lastIcon(".ma-fork")));
  }
  // The owner's layout: a message, a reply, a system row ("Ask was answered"), the next message: at rest (where a
  // pointer hovers, no hidden row's room between them), then the reply hovered.
  await app.run(ADD_SYS_ROW);
  await shot(`${tag}-04a-earlier-reply-unhovered`, async () => {
    await away();
    await app.run(`[...document.querySelectorAll('.th .ag')].at(-2).querySelector('.ag-tl').scrollIntoView({ block: 'center' })`);
  });
  if (theme === "dark") geometry[view.name].earlier = await app.run(GEOMETRY_EXPR).then((g) => ({ reply: g.replies.at(-2), message: g.messages[0] })).catch((e) => String(e.message).slice(0, 300));
  await shot(`${tag}-04-earlier-reply`, async () => {
    await away();
    await app.run(`[...document.querySelectorAll('.th .ag')].at(-2).querySelector('.ag-tl').scrollIntoView({ block: 'center' })`);
    if (hovers) await move(`[...document.querySelectorAll('.th .ag')].at(-2).querySelector(':scope>.txb p:last-of-type') ?? [...document.querySelectorAll('.th .ag')].at(-2)`);
  });
  // The member's bubble as it rests (no pointer on it: its row hidden where a pointer hovers), then hovered.
  if (hovers)
    await shot(`${tag}-05a-message-unhovered`, async () => {
      await away();
      await app.run(`[...document.querySelectorAll('.th .msgs .me')].at(-1).scrollIntoView({ block: 'center' })`);
    });
  await shot(`${tag}-05-message-row`, async () => {
    await away();
    await app.run(`[...document.querySelectorAll('.th .msgs .me')].at(-1).scrollIntoView({ block: 'center' })`);
    // The pointer comes down from the bubble, as a person's does: the row takes no pointer till its message is hovered.
    if (hovers) {
      await move(`[...document.querySelectorAll('.th .msgs .me')].at(-1).querySelector('.me-b')`);
      await wait(250);
      await move(`[...document.querySelectorAll('.th .msgs .me')].at(-1).querySelector('.me-tl .me-edit svg')`);
    }
  });
  if (theme === "dark") geometry[view.name].message = await app.run(GEOMETRY_EXPR).then((g) => g.messages.at(-1)).catch((e) => String(e.message).slice(0, 300));
  await shot(`${tag}-06-versioned-row`, async () => {
    await away();
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(edited)} } })`);
    await app.until(`!!document.querySelector('.th .vsw')`, 30_000);
    await wait(600);
    if (!(await bringIn(app, `document.querySelector('.th .vsw').closest('.me')`))) throw new Error("the versioned message did not stay on screen");
    if (hovers) await move(`document.querySelector('.th .vsw').closest('.me').querySelector('.me-tl .me-copy svg')`);
  });
  if (theme === "dark") geometry[view.name].versioned = await app.run(GEOMETRY_EXPR).then((g) => g.messages.find((m) => m.versioned)).catch((e) => String(e.message).slice(0, 300));
  // The typed message and the dictated ones under it, at rest: each mark in its bubble, always shown; where a pointer
  // hovers, the rows wait for it.
  const firstDictated = `[...document.querySelectorAll('.th .msgs > article.me')].find((e) => e.querySelector(':scope > .me-b > .me-b-dict'))`;
  await shot(`${tag}-07-dictated-row`, async () => {
    await away();
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(spoken)} } })`);
    await app.until(`${DICT}.length >= 2 && document.querySelectorAll('.th .ag .ag-tl').length >= 3`, 30_000);
    await wait(600);
    if (!(await bringIn(app, firstDictated))) throw new Error("the dictated message did not stay on screen");
  });
  if (theme === "dark") geometry[view.name].dictated = await app.run(GEOMETRY_EXPR).then((g) => g.messages.filter((m) => m.dictated)).catch((e) => String(e.message).slice(0, 300));
  // Where a pointer hovers: the sentence's bubble hovered, its row shown under it beside the mark in the bubble.
  if (hovers) await shot(`${tag}-07b-dictated-row-hovered`, () => move(`(${firstDictated}).querySelector(':scope > .me-b')`));
}
await finish();

/** The numbers and notes written, the app closed, and the trackpad's views taken in a run of their own. */
async function finish() {
  const kept = (name, empty) => (only && existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : empty);
  writeFileSync(join(out, "geometry.json"), J({ ...JSON.parse(kept("geometry.json", "{}")), ...geometry }, null, 2) + "\n");
  writeFileSync(join(out, "notes.txt"), kept("notes.txt", "") + notes.map((n) => n + "\n").join(""));
  console.log(notes.join("\n"));
  await app.close();
  if (!only) {
    const trackpad = VIEWS.filter((v) => v.trackpad).map((v) => v.name);
    if (trackpad.length) execFileSync(process.execPath, [fileURLToPath(import.meta.url), out, ...(dist ? ["--dist", dist] : []), ...(workOnly ? ["--work"] : []), ...(marks ? [`--${marks}`] : []), ...(density ? ["--density", density] : []), ...(tat > 0 ? ["--themes", themes.join(",")] : []), "--views", trackpad.join(",")], { stdio: "inherit" });
  }
  process.exit(0);
}
