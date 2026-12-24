// Pictures of Copy and Fork from here (`thread.fork`), for looking at by eye (the 4-Layer UI gate's contact sheet):
// a Home thread's message row (Copy, Edit, Fork) and a finished reply's row (Copy, Fork), the thread's More with Fork
// thread, a project discussion's fork with its "Forked from" line and the sidebar's Discussions, the source's Lineage
// naming the fork, a settled thread (Edit gone) and an edited one (`2 of 2`), and the "Fork thread?" confirm a Fork
// asks first, its "Never show this again" box clear and then ticked. Desktop 1440x900 with a mouse, tablet
// 834x1194 and phone 390x844 with a finger, each in Dark and Light. Not a test: a step that fails is noted, and its
// picture taken as the screen stands.
// CHROME=… node test/fork-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const get = (hub, what, args) => JSON.parse(execFileSync(HUB, ["get", what, JSON.stringify(args), "--data", hub]).toString()).result;
const rows = (hub, kind) => get(hub, "rows", { kind }).map((r) => r.row);
const out = resolve(process.argv[2] ?? "fork-shots");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const app = await openApp({ hover: true });
const hub = app.hub;
const project = app.world.projects[0];
const made = (r) => r.result.output.row.id;
const go = (id, proj = null, more = {}) => app.run(`__pill.go({ project: ${J(proj)}, screen: { kind: "thread", id: ${J(id)}, ...${J(more)} } })`);
const replies = async (id, proj, n) => {
  await go(id, proj);
  try {
    await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= ${n}`, 180_000);
  } catch (e) {
    const row = rows(hub, "thread").find((t) => t.id === id);
    throw new Error(`${e.message}: the thread is ${row?.state}, ${row?.queued?.length ?? 0} queued, turn ${row?.turn ?? "none"}`);
  }
};
const memberSeqs = (id) => get(hub, "transcript", { thread: id, after: 0, limit: 5000 }).filter((p) => p.entry?.kind === "message" && p.entry?.from?.kind === "member").map((p) => p.seq);

// ── The threads the pictures show ──
// One new thread, answered twice and then edited (the message row, the reply row, More, and `2 of 2`); the demo's own
// seeded threads with their conversations for the rest, so no picture waits on a slot for a new turn.
const home = made(cmd(hub, "thread.create", { title: "Release notes plan", harness: "claude-code" }));
cmd(hub, "thread.send", { thread: home, text: "Draft the release notes for this week" });
await replies(home, null, 1);
cmd(hub, "thread.send", { thread: home, text: "Make the summary shorter" });
await replies(home, null, 2);
const [, second] = memberSeqs(home);
cmd(hub, "thread.edit", { thread: home, message: second, text: "Make the summary shorter, three lines at most" });
await go(home);
await app.until(`!!document.querySelector('.th .vsw') && document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 120_000);
const edited = home;

// A thread with a conversation in its transcript (the demo seeds them through the node, whoever spoke first).
const said = (t) => {
  try {
    return get(hub, "transcript", { thread: t.id, after: 0, limit: 50 }).some((p) => p.entry?.kind === "message");
  } catch {
    return false;
  }
};
const roles = rows(hub, "role");
const hiveRole = (t) => roles.find((r) => r.id === t.role)?.project_role === "hive";
const threads = rows(hub, "thread");
const listed = (t) => !t.assistant && !t.parent && t.state !== "archived" && t.state !== "running" && t.state !== "queued" && t.id !== home;
// The demo's own Home thread with a conversation, else a copy of the new one (a fork holds its conversation at once).
const settled = threads.find((t) => !t.project && listed(t) && said(t))?.id ?? made(cmd(hub, "thread.fork", { thread: home, title: "Old release notes" }));
cmd(hub, "thread.archive", { thread: settled });
const discussion = threads.find((t) => t.project === project && listed(t) && hiveRole(t) && said(t))?.id;
if (!discussion) throw new Error("no discussion with a conversation to fork");
const fork = made(cmd(hub, "thread.fork", { thread: discussion }));

// ── The pictures ──
const VIEWS = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
const center = (sel) => `(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.scrollIntoView({ block: 'center' }); return true; })()`;
async function shot(view, theme, scene, prepare) {
  const file = join(out, `${view.name}-${theme}-${scene}.png`);
  try {
    await prepare();
    await wait(500);
  } catch (e) {
    notes.push(`${view.name} ${theme} ${scene}: ${e.message.slice(0, 300)}`);
  }
  await app.shot(file);
  console.log(`shot ${file}`);
}
// Brings a message into view as a person scrolls (the wheel), which stops a thread's list following its end, until it
// stays there: the whole message where it fits above the composer, else its row of controls. `el` is an expression.
// Below the thread's header (its title, its fork line, its state), above the composer.
const shown = (el) => `(() => { const m = ${el}; if (!m) return null; const head = document.querySelector('.th .thh')?.getBoundingClientRect().bottom ?? 60; const fits = m.getBoundingClientRect().height <= innerHeight - head - 190; const r = (fits ? m : m.querySelector('.me-tl') ?? m).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, mid: r.top + r.height / 2, head }; })()`;
async function bring(view, el) {
  const inView = async () => {
    const r = await app.run(shown(el));
    return !!r && r.top >= r.head + 8 && r.bottom <= view.height - 170;
  };
  for (let i = 0; i < 14 && !(await inView()); i++) {
    const r = await app.run(shown(el));
    if (!r) throw new Error("no such message");
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: Math.round(view.width * 0.6), y: Math.round(view.height / 2), deltaX: 0, deltaY: Math.round(r.mid - view.height / 2 + 40) });
    await wait(600);
  }
  await wait(700);
  if (!(await inView())) throw new Error("the message would not stay in view");
}
// A row as drawn, for the audit: where each control sits, so overlap, a wrap or one cut off is seen in numbers too.
const geometryOf = (el) =>
  app
    .run(`(() => { const r = (${el})?.querySelector('.me-tl'); if (!r) return null; const box = r.getBoundingClientRect(); return { row: [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)], kids: [...r.querySelectorAll(':scope > *, .vsw > *')].map((c) => { const b = c.getBoundingClientRect(); return [c.className || c.tagName, Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }), inView: box.top >= 0 && box.bottom <= innerHeight }; })()`)
    .catch(() => null);
const hover = async (sel) => {
  const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 20) }; })()`);
  if (at) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
};

for (const view of VIEWS) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 2, mobile: view.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", view.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  // A finger's screen says so to the page's media queries too: no hover, a coarse pointer.
  const media = view.touch ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] : [];
  await app.send("Emulation.setEmulatedMedia", { features: media }).catch((e) => notes.push(`${view.name}: media not emulated: ${e.message}`));
  for (const theme of ["dark", "light"]) {
    await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), location.reload(), true)`);
    await wait(800);
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);

    await shot(view, theme, "01-home-message-row", async () => {
      await go(home);
      await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 20_000);
      const first = `document.querySelector('.th .me')`;
      await bring(view, first);
      if (!view.touch) await app.run(`${first}.querySelector('.me-copy')?.focus()`);
    });
    notes.push(`${view.name} ${theme} first message row: ${J(await geometryOf(`document.querySelector('.th .me')`))}`);
    await shot(view, theme, "02-home-reply-row", async () => {
      const last = `[...document.querySelectorAll('.th .ag')].at(-1)`;
      await app.run(`${last}.querySelector('.ag-tl').scrollIntoView({ block: 'center' })`);
      if (!view.touch) {
        await app.run(`document.activeElement?.blur()`);
        await hover(".th .ag:last-of-type .ag-tl");
        await app.run(`${last}.querySelector('.ag-tl .ma-copy')?.focus()`);
      }
    });
    await shot(view, theme, "03-home-more-menu", async () => {
      await app.run(`document.activeElement?.blur()`);
      await app.run(`document.querySelector('.th header [aria-label=More]').click()`);
      await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === 'Fork thread')`, 5_000);
    });
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait(300);

    await shot(view, theme, "04-discussion-fork", async () => {
      await go(fork, project);
      await app.until(`!!document.querySelector('.th .th-fork') && !!document.querySelector('.th .ag')`, 20_000);
      await app.run(`document.querySelector('.th .msgs, .th')?.scrollTo?.(0, 0)`);
    });
    await shot(view, theme, "05-source-lineage", async () => {
      if (view.width <= 600) await go(discussion, project, { lineage: true });
      else {
        await go(discussion, project);
        await app.until(`!!document.querySelector('.th .lnc')`, 20_000);
        if (!(await app.run(`!!document.querySelector('.lnp')`))) await app.run(`document.querySelector('.th .lnc').click()`);
      }
      await app.until(`document.body.textContent.includes('Forked thread')`, 20_000);
    });
    if (view.width > 600) await app.run(`document.querySelector('.th .lnc[aria-pressed=true], .th .lnc[aria-expanded=true]')?.click()`).catch(() => {});

    await shot(view, theme, "06-settled", async () => {
      await go(settled);
      await app.until(`!!document.querySelector('.th .me .me-tl')`, 20_000);
      const me = `[...document.querySelectorAll('.th .me')].filter((m) => m.querySelector('.me-tl')).at(-1)`;
      await bring(view, me);
      if (!view.touch) await app.run(`${me}.querySelector('.me-copy')?.focus()`);
      const row = await app.run(`(() => { const t = (${me}).querySelector('.me-tl'); return { copy: !!t.querySelector('.me-copy'), fork: !!t.querySelector('.me-fork'), edit: !!t.querySelector('.me-edit') }; })()`);
      if (!row.copy || !row.fork || row.edit) throw new Error(`a settled message's row is Copy and Fork alone: ${J(row)}`);
    });
    notes.push(`${view.name} ${theme} settled row: ${J(await geometryOf(`[...document.querySelectorAll('.th .me')].filter((m) => m.querySelector('.me-tl')).at(-1)`))}`);
    await shot(view, theme, "07-versioned", async () => {
      await go(edited);
      await app.until(`!!document.querySelector('.th .vsw')`, 30_000);
      // A thread opened follows its end once its list has drawn: the edited message is brought into view after that.
      await bring(view, `document.querySelector('.th .vsw')?.closest('.me')`);
      // No turn of the version shown is drawn as a header with nothing under it.
      const empty = await app.run(`[...document.querySelectorAll('.th .ag')].filter((a) => !a.querySelector('.hd ~ *')).length`);
      if (empty) throw new Error(`${empty} empty turn header(s)`);
      if (!view.touch) await app.run(`document.querySelector('.th .vsw').closest('.me').querySelector('.me-copy')?.focus()`);
    });
    notes.push(`${view.name} ${theme} versioned row: ${J(await geometryOf(`document.querySelector('.th .vsw')?.closest('.me')`))}`);

    // "Fork thread?" from the last reply's Fork, the box clear, then ticked; let go with Cancel, so nothing is kept.
    const confirm = `document.querySelector('.u-confirm')`;
    await shot(view, theme, "08-fork-confirm", async () => {
      await go(home);
      await app.until(`document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 20_000);
      await app.run(`localStorage.removeItem('pill.fork.skip_confirm')`);
      await app.run(`[...document.querySelectorAll('.th .ag')].at(-1).querySelector('.ag-tl').scrollIntoView({ block: 'center' })`);
      await app.run(`[...document.querySelectorAll('.th .ag')].at(-1).querySelector('.ag-tl .ma-fork').click()`);
      await app.until(`!!${confirm} && ${confirm}.textContent.includes('Fork thread?')`, 5_000);
    });
    notes.push(`${view.name} ${theme} confirm: ${J(await app.run(`(() => { const c = ${confirm}; if (!c) return null; const b = c.getBoundingClientRect(), l = c.querySelector('.ma-fork-skip')?.getBoundingClientRect(); return { sheet: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)], line: l && [Math.round(l.left), Math.round(l.top), Math.round(l.width), Math.round(l.height)] }; })()`).catch(() => null))}`);
    await shot(view, theme, "09-fork-confirm-ticked", async () => {
      await app.run(`${confirm}.querySelector('.ma-fork-skip input').click()`);
      await app.until(`${confirm}.querySelector('.ma-fork-skip input').checked`, 2_000);
    });
    await app.run(`[...(${confirm}?.querySelectorAll('.u-sheet-f button') ?? [])].find((b) => b.textContent.trim() === 'Cancel')?.click()`).catch(() => {});
    await app.until(`!${confirm}`, 5_000).catch((e) => notes.push(`${view.name} ${theme}: the confirm stayed open: ${e.message}`));
    if (await app.run(`localStorage.getItem('pill.fork.skip_confirm')`)) notes.push(`${view.name} ${theme}: Cancel kept the box`);
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
await app.close();
process.exit(0);
