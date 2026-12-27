// Pictures of Windows' High Contrast (`forced-colors: active`) in the running app, for the UI quality gate's look by eye
// (engineering/ui-quality-gate): Find in a thread (its bar, its switches on and off, the match stepped onto beside the
// others, the way back to the live end) and in a task's own flow, a metered session's screenshots (a phone's sheet, the
// frame shown, one enlarged), the icon buttons of an outcome's and a task's heads and of the Assistant's bar, and the
// kit's two fields under a chosen accent; at the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone
// (390x844, a finger). The scenes are high-contrast-forced-colors.test.mjs's too. Not a test of the suite.
//
//   CHROME=… node test/high-contrast-followup-shots.mjs <folder> [<an older build's dist>]
//
// With an older build each scene is also taken `-before`, in the same page with that build's stylesheets in place of its
// own, and with no forced colors the two must be the same picture byte for byte: a difference is a failure (exit 1).

import { cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { MODES, VIEWS, at, atScene, scenes, seedScenes, wait } from "./high-contrast-forced-colors-shots.mjs";
import { keyTo, places } from "./high-contrast-keyboard-shots.mjs";

const J = JSON.stringify;
const HOME = { hash: "", ready: `!!document.querySelector('.col, .main') && __pill.the().status.caughtUp` };
/** A Wiki doc with a match in each kind of words Find meets: plain, bold beside plain, a link's, code's, and a table's small ones. */
const DOC = { slug: "harbor-notes", title: "Harbor notes", body: "The harbor opens at six.\n\nWalk the **harbor gate** twice before noon.\n\nSee the [harbor list](https://example.com/list) for the berths.\n\nSet `harbor.yaml` once.\n\n| Harbor | Berths |\n| --- | --- |\n| Old harbor | 12 |\n| New quay | 8 |\n" };
/** The first `selector` in sight. */
const seen = (selector) => `[...document.querySelectorAll(${J(selector)})].find((e) => e.getClientRects().length)`;
const go = (project, screen) => `(__pill.go(${J({ project, screen })}), true)`;

/**
 * The app with a long discussion to search, once its history is told, on what the other High Contrast scenes read.
 * `accents`: on a hub that offers Appearance, so an accent can be chosen.
 */
export async function openFollowup({ accents = false, signal = null, ...options }) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  if (accents) process.env.PILL_DEMO_HUB_ENV = J({ ...JSON.parse(had || "{}"), PILL_HUB_FEATURES: "appearance_customization" });
  const app = await openApp({ plugins: true, long: 1, entries: 1200, ...options, signal }).finally(() => {
    if (!accents) return;
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  });
  try {
    const thread = app.world.long[0];
    for (let i = 0; i < 240 && !(Number(rows(app.hub, "thread").find((t) => t.id === thread)?.last_seq ?? 0) > 400); i++) await wait(1000);
    const ids = seedScenes(app);
    const items = rows(app.hub, "item").filter((i) => i.outcome && !i.closed && i.state !== "closed");
    const task = items.find((i) => i.claim?.thread) ?? items[0];
    const project = rows(app.hub, "thread").find((t) => t.id === thread)?.project ?? null;
    const wrote = cmd(app.hub, "wiki.write", { project: ids.project, ...DOC, summary: "Notes for the shots", expected_version: 0, change_summary: "New" });
    if (wrote?.ok === false) throw new Error(`the doc was not written: ${J(wrote).slice(0, 300)}`);
    return Object.assign(app, { ids, find: { thread, project, task: task.id, outcome: task.outcome, home: task.project ?? null } });
  } catch (e) {
    await app.close();
    throw e;
  }
}

/** What is typed in the Find bar in sight, and its count waited on. */
async function find(app, text) {
  await app.until(`!!${seen(".tf-in")}`, 10_000);
  await app.run(`(() => { const i = ${seen(".tf-in")}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await app.until(`/[1-9]/.test(${seen(".tf-n")}?.textContent ?? '')`, 20_000);
}
const enter = (app, shiftKey) => app.run(`(${seen(".tf-in")}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: ${shiftKey}, bubbles: true, cancelable: true })), true)`);
/** Find opened as a person opens it: a finger's from the head, a mouse's by the platform's own key. */
const openBar = (app, within) => app.run(`(() => { const b = ${seen(`${within} .tf-open`)}; if (b) b.click(); else { const mac = /Mac|iPhone|iPad/.test(navigator.userAgent); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })); } return true; })()`);
/** A switch of the Find bar in sight, by its words, turned on or off. */
export async function toggle(app, words, on) {
  const b = `[...document.querySelectorAll('.tf-opts .tf-t[aria-pressed]')].find((e) => e.getClientRects().length && e.textContent.trim() === ${J(words)})`;
  await app.run(`(() => { const b = ${b}; if (b.getAttribute('aria-pressed') !== ${J(String(on))}) b.click(); return true; })()`);
  await app.until(`${b}?.getAttribute('aria-pressed') === ${J(String(on))}`, 5_000);
  await wait(500);
}
/** The match stepped onto and one more in sight: Find walked back until both are. */
const PAIR = `(() => { const box = (n) => [...(CSS.highlights.get(n) ?? [])].map((r) => r.getClientRects()[0]).filter((b) => { if (!b || b.width < 8 || b.top < 0 || b.bottom > innerHeight) return false; const e = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2); return !!e?.closest('.msgs'); }); return box('pill-find-current').length > 0 && box('pill-find').length > 0; })()`;

/** The match stepped onto: the words it is in, their size, and whether each element it runs through, and no other, is marked. */
export const CURRENT = `(() => { const r = [...(CSS.highlights.get('pill-find-current') ?? [])][0]; if (!r) return null; const c = r.commonAncestorContainer, on = []; const w = document.createTreeWalker(c.nodeType === 3 ? c.parentNode : c, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (r.intersectsNode(n) && !(n === r.endContainer && !r.endOffset) && !(n === r.startContainer && r.startOffset === n.length)) on.push(n.parentElement); const set = [...new Set(on)], got = [...document.querySelectorAll('[data-tf-current]')]; return { in: set.map((e) => e.closest('a') ? 'a' : e.closest('code, [data-markdown=inline-code]') ? 'code' : e.closest('th, [data-markdown=th]') ? 'th' : e.closest('td, [data-markdown=td]') ? 'td' : (e.dataset.markdown ?? e.tagName.toLowerCase())), size: Math.min(...set.map((e) => parseFloat(getComputedStyle(e).fontSize))), marked: got.length === set.length && set.every((e) => got.includes(e)), boxes: [...r.getClientRects()].filter((b) => b.width > 2).map((b) => [b.left, b.top, b.right, b.bottom]) }; })()`;
/** A step of the doc's own Find. */
export const wikiStep = async (app) => (await app.run(`(document.querySelector('.wk .wk-find-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true)`), await wait(450));
export async function wikiFind(app, text) {
  await app.run(`(() => { const i = document.querySelector('.wk .wk-find-in'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await app.until(`/^[1-9]/.test(document.querySelector('.wk .wk-find-n')?.textContent ?? '')`, 10_000);
  await wait(500);
}

/** Each place of this wave, as `atScene` takes it, `null` where a size has none. */
export function followups(app) {
  const f = app.find;
  const openFind = async (a) => {
    await openBar(a, ".th");
    await find(a, "gateway");
    await enter(a, true);
    await wait(700);
  };
  const thread = { ...HOME, open: go(f.project, { kind: "thread", id: f.thread }), opened: `!!document.querySelector('.th .msgs [data-k]')` };
  return {
    // One switch on, the others off; the match stepped onto with another beside it.
    find: () => ({
      ...thread,
      name: "find",
      act: async (a) => {
        await openFind(a);
        await toggle(a, "Tool output", true);
        for (let i = 0; i < 12 && !(await a.run(PAIR)); i++) (await enter(a, true), await wait(600));
        if (!(await a.run(PAIR))) throw new Error("no two matches in sight");
        await wait(500);
      },
    }),
    // The match stepped onto in small words (a changed file's name, code), with another in sight.
    small: () => ({
      ...thread,
      name: "find-small",
      act: async (a) => {
        await openFind(a);
        await toggle(a, "Tool output", true);
        const there = async () => (await a.run(PAIR)) && (await a.run(CURRENT))?.size <= 13;
        for (let i = 0; i < 16 && !(await there()); i++) (await enter(a, true), await wait(600));
        if (!(await there())) throw new Error("no match in small words stepped onto");
        await wait(500);
      },
    }),
    // A Wiki doc's Find, which paints as a thread's: on its first match.
    wiki: () => ({
      ...HOME,
      name: "find-doc",
      open: go(app.ids.project, { kind: "wiki", slug: DOC.slug }),
      opened: `/berths/.test(document.querySelector('.wk .wk-read .wk-md')?.textContent ?? '') && !!${seen(".wk .wk-find-open")}`,
      act: async (a) => {
        await wait(500);
        await a.run(`(${seen(".wk .wk-find-open")}.click(), true)`);
        await a.until(`!!document.querySelector('.wk .wk-find-in')`, 10_000);
        await wikiFind(a, "harbor");
      },
    }),
    // Round to the thread's first messages: away from its live end, the way back is offered.
    jump: () => ({
      ...thread,
      name: "find-jump",
      act: async (a) => {
        await openBar(a, ".th");
        await find(a, "artifact store");
        for (let i = 0; i < 6 && !(await a.run(`!!document.querySelector('.tf-jump')`)); i++) (await enter(a, false), await wait(1200));
        await a.until(`!!document.querySelector('.tf-jump')`, 20_000);
        await wait(700);
      },
    }),
    task: () => ({
      ...HOME,
      name: "task",
      open: go(f.home, { kind: "outcome", id: f.outcome, item: f.task }),
      opened: `!!${seen(".tkd .tf-open, .tkd .ih")}`,
    }),
    taskFind: () => ({
      ...HOME,
      name: "task-find",
      open: go(f.home, { kind: "outcome", id: f.outcome, item: f.task }),
      opened: `!!${seen(".tkd .tf-open")}`,
      act: async (a) => {
        await openBar(a, ".tkd");
        await a.until(`!!${seen(".tf-inline .tf-bar")}`, 10_000);
        await wait(500);
      },
    }),
    outcome: () => ({ ...HOME, name: "outcome", open: go(f.home, { kind: "outcome", id: f.outcome }), opened: `!!${seen(".s10e .omc")}` }),
    // The session's screenshots, from the thread's own preview of it; no live stream in that, which never stands still.
    screenshots: () => ({
      ...thread,
      name: "screenshots",
      act: async (a) => {
        await a.run(`__pill.sessions.fixture('ios', ${J({ thread: f.thread, frames: 24, embed: false })}).then(() => true)`);
        await a.until(`!!${seen(".lsp .lsp-shots")}`, 10_000);
        await a.run(`(${seen(".lsp .lsp-shots")}.click(), true)`);
        await a.until(`document.querySelectorAll('.ssp-f').length > 8 && document.querySelector('.th > .ssp').getAnimations().every((x) => x.playState !== 'running')`, 10_000);
        await wait(700);
      },
      done: (a) => a.run(`(__pill.sessions.clear(), true)`),
    }),
    enlarged: () => ({
      ...followups(app).screenshots(),
      name: "screenshot-enlarged",
      act: async (a) => {
        await followups(app).screenshots().act(a);
        await a.run(`(${seen(".ssp-acts > .btn")}.click(), true)`);
        await a.until(`!!document.querySelector('.th > .ssp-big')`, 5_000);
        await wait(500);
      },
    }),
  };
}
/** An accent chosen (or none), as its page chooses one. */
export async function accent(app, value) {
  await app.until(`typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true`, 30_000);
  await app.run(`__pillAppearance.changeAppearance(${J({ accent: value })}).then(() => true)`);
  await app.until(`document.documentElement.hasAttribute('data-u-accent') === ${!!value}`, 10_000);
}

/** The app's own build beside an older one's stylesheets: one folder to serve, and which sheet stands for which. */
function beside(older) {
  const dist = join(mkdtempSync(join(tmpdir(), "pill-hc-")), "dist");
  cpSync(resolve(dirname(fileURLToPath(import.meta.url)), "../dist"), dist, { recursive: true });
  const css = (d) => readdirSync(join(d, "assets")).filter((n) => n.endsWith(".css"));
  const stem = (n) => n.replace(/-[\w-]{8}\.css$/, "");
  const [now, was] = [css(dist), css(older)];
  const swap = {};
  for (const n of now.filter((x) => !was.includes(x))) {
    const from = was.filter((x) => !now.includes(x) && stem(x) === stem(n));
    if (from.length !== 1) throw new Error(`${n}: ${from.length} older sheets of its name`);
    cpSync(join(older, "assets", from[0]), join(dist, "assets", `was-${from[0]}`));
    swap[n] = `was-${from[0]}`;
  }
  return { dist, swap };
}
/** The page drawn by the older sheets (`true`) or its own again; how many were changed. */
const dress = (app, swap, old) => app.run(`(async () => {
  const swap = ${J(swap)}, back = Object.fromEntries(Object.entries(swap).map(([a, b]) => [b, a])), by = ${old} ? swap : back;
  let n = 0;
  for (const l of [...document.querySelectorAll('link[rel=stylesheet]')]) {
    const name = l.href.split('/').pop(), to = by[name];
    if (!to) continue;
    const next = l.cloneNode(); next.href = l.href.replace(name, to); next.removeAttribute('integrity');
    await new Promise((ok, no) => { next.onload = ok; next.onerror = () => no(new Error(to)); l.after(next); });
    l.remove(); n++;
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return n;
})()`);

async function main() {
  const out = resolve(process.argv[2] ?? "high-contrast-followup-shots");
  mkdirSync(out, { recursive: true });
  const { dist, swap } = process.argv[3] ? beside(resolve(process.argv[3])) : { dist: "", swap: null };
  if (swap) console.log(`older sheets: ${J(swap)}`);
  const failed = [];
  let taken = 0, same = 0;
  await Promise.all(VIEWS.filter((v) => (process.env.VIEWS ?? v.view).split(",").includes(v.view)).map(async (v) => {
    const app = await openFollowup({ width: v.width, height: v.height, hover: !v.finger, dist });
    const phone = v.view === "phone";
    try {
      await app.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      const mine = followups(app), older = { ...scenes(app.ids), ...places(app.ids) };
      const list = [mine.find(), mine.small(), mine.wiki(), mine.jump(), mine.outcome(), mine.task(), mine.taskFind(), mine.screenshots(), mine.enlarged(), ...["tabs", "access", "senders", "search", "role"].map((k) => older[k](phone, v.finger))];
      const png = async () => Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64");
      for (const mode of MODES)
        for (const forced of [true, false])
          for (const scene of list) {
            const name = `${scene.name}-${v.view}-${forced ? "hc" : "normal"}-${mode === "ink" ? "dark" : "light"}`;
            try {
              await atScene(app, { ...v, mode, forced }, scene);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: v.width - 2, y: v.height - 2 });
              // The Assistant's Pre-approve with the keyboard on it; nothing else has the focus.
              if (forced && phone && /^assistant/.test(scene.name)) await keyTo(app, ".asx .amh > .ib.apreb");
              else await app.run(`(document.activeElement?.blur(), true)`);
              await wait(400);
              if (forced) {
                // The older one first, so both are drawn afresh by sheets just put in.
                if (swap) {
                  if (!(await dress(app, swap, true))) throw new Error("no older sheet took");
                  await wait(500);
                  writeFileSync(join(out, `${name}-before.png`), await png());
                  await dress(app, swap, false);
                  await wait(500);
                }
                writeFileSync(join(out, `${name}.png`), await png());
                taken++;
              } else if (swap) {
                // Three pairs at most: a clock or a working thread's mark may move between two pictures.
                let equal = false, tries = 0;
                for (; tries < 6 && !equal; tries++) {
                  const now = await png();
                  if (!(await dress(app, swap, true))) throw new Error("no older sheet took");
                  await wait(500);
                  const was = await png();
                  await dress(app, swap, false);
                  await wait(500);
                  equal = now.equals(was);
                  if (tries === 0 || equal) (writeFileSync(join(out, `${name}.png`), now), equal || writeFileSync(join(out, `${name}-was.png`), was));
                }
                console.log(`${equal ? "same" : "DIFFERS"} ${name} (pair ${tries})`);
                if (equal) same++;
                else failed.push(`${name}: not the same picture with no forced colors`);
              }
            } catch (e) {
              failed.push(`${name}: ${String(e.message).slice(0, 400)}`);
            }
            if (scene.done) await scene.done(app).catch(() => {});
          }
    } finally {
      await app.close();
    }
  }));
  console.log(`high contrast follow-up shots: ${taken} in ${out}, ${same} normal ones the same byte for byte, ${failed.length} failed`);
  for (const m of failed) console.log(`FAIL ${m}`);
  writeFileSync(join(out, "result.json"), J({ taken, same, failed }));
  process.exit(failed.length ? 1 : 0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
