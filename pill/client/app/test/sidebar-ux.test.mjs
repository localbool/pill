// The sidebar as the member shapes it, in the page: Home's threads put in order with Alt+Up/Down and kept, pinned
// ones first with a rule under them, each row saying when it last took a turn (a running one shows its
// running mark there instead); the column dragged wider, pushed in until it folds away, brought back by Cmd+\ or from
// the window's left edge, its width kept; and asks in Recommended and in every other Needs you group approved by a
// tick, or many at once by sweeping over the ticks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { BUSY } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const cmdAs = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--as-thread-id", thread, "--data", hub]).toString());
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(f, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(100);
  }
}

/** The centre of an element in the page, `[x, y]`. */
const centre = (el) => `(() => { const r = (${el}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`;
const mouse = (app, type, [x, y], buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
/** A mouse pressed at `from`, moved there through `via` in steps, and let go at the last point (`hold`: not let go). */
async function drag(app, from, points, { hold = false } = {}) {
  await mouse(app, "mouseMoved", from);
  await mouse(app, "mousePressed", from, 1);
  let at = from;
  for (const to of points) {
    for (let i = 1; i <= 6; i++) await mouse(app, "mouseMoved", [at[0] + ((to[0] - at[0]) * i) / 6, at[1] + ((to[1] - at[1]) * i) / 6], 1);
    at = to;
  }
  if (!hold) await mouse(app, "mouseReleased", at);
  return at;
}
/** A key pressed on an element, focused first. */
const KEY = (el, key, mods = {}) => `(() => { const el = ${el}; if (!el) return false; el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { ...${J({ key, ...mods })}, bubbles: true, cancelable: true })); return true; })()`;
/** The field that has the focus, if one has: the shortcut that folds the column never takes a key typed into one. */
const IN_FIELD = `(() => { const a = document.activeElement; return !!a && (a.isContentEditable || a.matches('input,textarea,select')); })()`;
/**
 * Cmd+\ (`ctrlKey`: Ctrl+\) pressed outside a field, as the member presses it to fold the column away or bring it back.
 * Home's composer takes the focus as the page opens, and a drag on the column's edge leaves it there, so the field is
 * left first.
 */
const SIDEBAR_KEY = (mod = "metaKey") => `(() => { if (${IN_FIELD}) document.activeElement.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', ${mod}: true, bubbles: true })); })()`;

test("Home threads keep the member's order: Alt+Up/Down, pinned first with a rule under them, when each last spoke", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const made = ["Home order A", "Home order B", "Home order C"].map((title) => cmd(app.hub, "thread.create", { title, harness: "claude-code" }).result.output.row.id);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    const SEC = `.col section[aria-label="Threads"]`;
    const LIST = `[...document.querySelectorAll(${J(`${SEC} li.trw[data-thread-id]`)})].map((li) => li.dataset.threadId)`;
    const ROW = (id) => `document.querySelector(${J(SEC)} + ' li.trw[data-thread-id="${id}"] .row')`;
    const LI = (id) => `document.querySelector(${J(SEC)} + ' li.trw[data-thread-id="${id}"]')`;
    const first = await app.until(`(() => { const l = ${LIST}; return ${J(made)}.every((id) => l.includes(id)) && l; })()`);

    // Alt+Down moves the focused Home thread one place, says so, and the record keeps it.
    const moving = first[0];
    assert.ok(await app.run(KEY(ROW(moving), "ArrowDown", { altKey: true })));
    const after = await app.until(`(() => { const l = ${LIST}; return l[1] === ${J(moving)} && l; })()`);
    assert.equal(after[0], first[1]);
    assert.match(await app.run(`document.querySelector('[data-announcer=polite]')?.textContent`), /moved to 2 of \d+$/);
    assert.equal(await app.run(`!!document.querySelector('[data-announcer]').closest('.col, .rail')`), false, "said outside the column and the rail");
    await eventually(() => rows(app.hub, "thread").find((t) => t.id === moving)?.rank, "the Home thread's rank kept");

    // A rename (any change but the member's order) moves nothing.
    cmd(app.hub, "thread.rename", { thread: after[2], title: "Renamed, not moved" });
    await app.until(`[...document.querySelectorAll(${J(`${SEC} li.trw .one`)})].some((e) => e.textContent === 'Renamed, not moved')`);
    assert.deepEqual((await app.run(LIST)).slice(0, 3), after.slice(0, 3));

    // Pin the third: first, with no pin icon, a rule under it, and Unpin offered.
    const pinning = after[2];
    const rowMenu = async (id, label) => {
      await app.run(`${LI(id)}.querySelector('.ra .row-more').click()`);
      await app.until(`[...document.querySelectorAll('.rmn:popover-open .mi')].some((m) => m.textContent.trim() === ${J(label)})`);
      await app.run(`[...document.querySelectorAll('.rmn:popover-open .mi')].find((m) => m.textContent.trim() === ${J(label)}).click()`);
    };
    await rowMenu(pinning, "Pin");
    await app.until(`${LIST}[0] === ${J(pinning)}`);
    await eventually(() => rows(app.hub, "thread").find((t) => t.id === pinning)?.pinned === true, "pinned in the record");
    assert.ok(await app.run(`!${LI(pinning)}.querySelector(':scope > .row .pin-mk') && !${LI(pinning)}.querySelector(':scope > .row use[href="#i-pin"]') && !!${LI(pinning)}.querySelector('.pin-rule')`));
    // Its menu offers Unpin now.
    await app.run(`${LI(pinning)}.querySelector('.ra .row-more').click()`);
    await app.until(`[...document.querySelectorAll('.rmn:popover-open .mi')].some((m) => m.textContent.trim() === 'Unpin')`);
    await app.run(`document.querySelector('.rmn:popover-open').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await app.until(`!document.querySelector('.rmn:popover-open')`);
    // The first unpinned does not climb into the pinned.
    const firstUnpinned = (await app.run(LIST))[1];
    assert.ok(await app.run(KEY(ROW(firstUnpinned), "ArrowUp", { altKey: true })));
    await sleep(400);
    assert.equal((await app.run(LIST))[0], pinning, "the pinned stays first");
    // Unpinned, it goes back among the rest by its place.
    await rowMenu(pinning, "Unpin");
    await eventually(() => rows(app.hub, "thread").find((t) => t.id === pinning)?.pinned === false, "unpinned in the record");
    await app.until(`!document.querySelector(${J(`${SEC} .pin-rule`)})`);

    // When each last took a turn, short, no mid-dots; the full moment for a screen reader. The demo's Home threads never
    // take a turn (no node runs them), so this is read where turns ran: a project's discussions.
    const spoke = [...new Set(rows(app.hub, "thread").filter((t) => t.project && (t.last_turn?.at || t.last_at)).map((t) => t.project))];
    assert.ok(spoke.length > 0, "the demo has a project whose threads took turns");
    let ats = [];
    let full = [];
    for (const p of spoke) {
      await app.run(`__pill.go({ project: ${J(p)}, screen: { kind: "none" } })`);
      // Those working now are folded into Working under the list: opened, their rows say it too. Waited for: early on
      // every discussion may still be on its first turn (running, or waiting for a slot), with no time to say yet.
      const ROWS = `.col section[aria-label="Discussions"] li.trw, .col .tfl[aria-label=Working] li.trw`;
      await app.run(`(() => { const b = document.querySelector('.col .tfl[aria-label=Working] .fh'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
      const found = await app.until(`document.querySelectorAll(${J(ROWS.split(", ").map((r) => `${r} .tr-at`).join(", "))}).length > 0`, 30_000).catch(() => false);
      if (!found) continue;
      ats = await app.run(`[...document.querySelectorAll(${J(ROWS.split(", ").map((r) => `${r} .tr-at`).join(", "))})].map((e) => e.textContent.trim())`);
      // In full: the row's tooltip, and said inside the row after its name.
      full = await app.run(`[...document.querySelectorAll(${J(ROWS.split(", ").map((r) => `${r}:has(> .tr-at) > button.row`).join(", "))})].map((b) => [b.title, [...b.querySelectorAll('.sr')].map((e) => e.textContent).join(''), !!b.querySelector('.run')])`);
      break;
    }
    assert.ok(ats.length > 0 && ats.every((t) => /^(now|\d+(m|h|d|w|mo|y))$/.test(t)), J(ats));
    // A row with its time is not running: no running mark beside it.
    assert.ok(full.length > 0 && full.every(([title, said, run]) => /^Last turn, \d+ \w{3} \d\d:\d\d$/.test(title) && said.includes(title) && !run), J(full));
  } finally {
    await app.close();
  }
});

test("a running thread (Home) and a running discussion (a project) show the running mark where the time would be", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    // What asks the stand-in node for a turn played piece by piece and held open (demo/seed.mjs `LIVE_ASK`, 20s).
    const LIVE_ASK = "show me live work";
    /** A row's facts: its running mark, its time, what it says to a screen reader, and where the mark sits. */
    const FACTS_OF = (li) => `((l) => {
      if (!l) return null;
      const b = l.querySelector(':scope>.row');
      const mk = b.querySelector(':scope>.mk:has(.run.mv)');
      const r = b.getBoundingClientRect();
      return {
        run: !!mk,
        at: l.querySelector(':scope>.tr-at')?.textContent.trim() ?? null,
        reading: l.dataset.reading ?? null,
        said: [...b.querySelectorAll('.sr')].map((e) => e.textContent).join(''),
        title: b.title,
        pad: parseFloat(getComputedStyle(b).paddingRight),
        gap: mk ? r.right - mk.getBoundingClientRect().right : null,
      };
    })(${li})`;
    // A row wherever the column draws it: running (and not pinned), in the Working fold; at rest, back in the list.
    const FACTS = (id) => FACTS_OF(`document.querySelector(${J(`.col li.trw[data-row-id="${id}"]`)})`);
    /** Opens the Working fold, where a running thread that is not pinned is listed. */
    const OPEN_WORKING = `(() => { const b = document.querySelector('.col .tfl[aria-label=Working] .fh'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return !!b; })()`;
    const running = (f) => {
      assert.equal(f.run, true, J(f));
      assert.equal(f.at, null, `no "now" beside the running mark: ${J(f)}`);
      assert.equal(f.said.match(/, running/g)?.length, 1, `said running once: ${J(f)}`);
      // The owner's R2 (UNIFIED_SPEC 7.1): every row keeps the same 48px end zone, running or not, and the running
      // mark ends 12px in from the row's end, on the edge where the times end.
      assert.ok(Math.abs(f.pad - 48) <= 0.5, `the 48px end zone: ${J(f)}`);
      assert.ok(Math.abs(f.gap - 12) <= 1, `the mark ends 12px in, where the times do: ${J(f)}`);
    };

    // A project's running discussion, one the seed keeps running if it shows (demo/seed.mjs `BUSY`): its running mark,
    // not "now". Found and read in one look, so its turn cannot end in between.
    const RUNNING = `(() => {
      ${OPEN_WORKING};
      const ls = [...document.querySelectorAll('.col .tfl[aria-label=Working] li.trw:has(>.row>.mk .run.mv)')];
      const l = ls.find((x) => ${J(BUSY)}.includes(x.querySelector(':scope>.row>.one')?.textContent)) ?? ls[0];
      return l ? { id: l.dataset.rowId, ...${FACTS_OF("l")} } : null;
    })()`;
    const spoke = [...new Set(rows(app.hub, "thread").filter((t) => t.project && t.origin?.kind === "member").map((t) => t.project))];
    let live = null;
    for (const p of spoke) {
      await app.run(`__pill.go({ project: ${J(p)}, screen: { kind: "none" } })`);
      live = await app.until(RUNNING, 15_000).catch(() => null);
      if (live) break;
    }
    assert.ok(live, "the demo has a running discussion");
    running(live);
    // The others: a row with its time has no running mark, a running one no time.
    const others = await app.run(`[...document.querySelectorAll('.col section[aria-label="Discussions"] li.trw, .col .tfl[aria-label=Working] li.trw')].map((l) => ({ run: !!l.querySelector(':scope>.row>.mk .run.mv'), at: !!l.querySelector(':scope>.tr-at') }))`);
    assert.ok(others.every((o) => !(o.run && o.at)), J(others));
    // Its turn over (stopped), the time is back where the mark was. Kept by an observer the moment it shows: the seed asks
    // its busy discussions again soon after they rest, so the resting row may not stay for long.
    await app.run(`(() => {
      window.__ended = null;
      const look = () => { const f = ${FACTS(live.id)}; if (!window.__ended && f && !f.run && f.at) window.__ended = f; };
      window.__endedObs?.disconnect();
      window.__endedObs = new MutationObserver(look);
      window.__endedObs.observe(document.querySelector('.col'), { subtree: true, childList: true, attributes: true, characterData: true });
      return true;
    })()`);
    // Resting, it goes back among the Discussions wherever its place is: the whole list is drawn (Show N more), so its row is
    // there to read, not behind the first few.
    await app.run(`document.querySelector('.col section[aria-label="Discussions"] [data-more-toggle=expand]')?.click()`);
    const stopped = cmd(app.hub, "thread.interrupt", { thread: live.id });
    const ended = await app.until(`window.__ended`, 45_000).catch(async (e) => {
      const t = rows(app.hub, "thread").find((x) => x.id === live.id);
      throw new Error(`${e.message}: ${J({ interrupt: stopped?.ok ?? stopped, row: await app.run(FACTS(live.id)), state: t?.state, turn: !!t?.turn, last: t?.last_turn })}`);
    });
    await app.run(`(window.__endedObs?.disconnect(), true)`);
    assert.match(ended.at, /^(now|1m)$/, J(ended));
    assert.doesNotMatch(ended.said, /, running/, J(ended));

    // A Home thread, asked for live work: the same.
    const home = cmd(app.hub, "thread.create", { title: "Home running", harness: "claude-code" }).result.output.row.id;
    cmd(app.hub, "thread.send", { thread: home, text: LIVE_ASK });
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    running(await app.until(`(() => { ${OPEN_WORKING}; const f = ${FACTS(home)}; return f?.run && f; })()`, 15_000));
  } finally {
    await app.close();
  }
});

test("the column takes a fifth of the window until set, drags wider, folds away when pushed in a lot, and comes back at the width it had", async (t) => {
  const app = await openApp({ width: 1440, signal: t.signal });
  try {
    const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
    const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
    const KEPT = `localStorage.getItem('pill.sidebar.width.v1')`;
    const resize = (width, height = 900) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
    await app.until(`!!${SPLIT}`);
    assert.equal(await app.run(`${SPLIT}.getAttribute('role')`), "separator");
    // None chosen: a fifth of the window, following it as it is resized.
    assert.equal(await app.run(KEPT), null);
    assert.equal(await app.run(COL_W), 288);
    for (const [vw, want] of [[1920, 384], [1200, 240], [834, 232], [1440, 288]]) {
      await resize(vw, vw === 834 ? 1194 : 900);
      await app.until(`innerWidth === ${vw} && ${COL_W} === ${want}`, 5_000);
    }
    assert.equal(await app.run(KEPT), null, "the default is never kept as if chosen");

    // Wider.
    const start = await app.run(centre(SPLIT));
    await drag(app, start, [[52 + 320, start[1]]]);
    await app.until(`${COL_W} === 320`);
    assert.equal(await app.run(`localStorage.getItem('pill.sidebar.width.v1')`), "320");

    // Pushed past its narrowest: held at 180, dimmed; further, folded; let go there, it stays folded.
    const s2 = await app.run(centre(SPLIT));
    const at = await drag(app, s2, [[52 + 150, s2[1]]], { hold: true });
    await app.until(`document.querySelector('.app.r27').classList.contains('sb-collapsing') && ${COL_W} === 180`);
    for (let i = 1; i <= 6; i++) await mouse(app, "mouseMoved", [at[0] - (at[0] - 30) * (i / 6), at[1]], 1);
    await app.until(`document.querySelector('.app.r27').classList.contains('sb-off')`);
    await mouse(app, "mouseReleased", [30, at[1]]);
    await app.until(`!!document.querySelector('.app.r27 > .sb-pull') && getComputedStyle(document.querySelector('.app.r27 > .col')).display === 'none'`);
    assert.equal(await app.run(`localStorage.getItem('pill.sidebar.collapsed.v1')`), "1");
    assert.equal(await app.run(`localStorage.getItem('pill.sidebar.width.v1')`), "320", "the width it had is kept");
    // The main pane has the window; nothing overflows.
    const main = await app.run(`(() => { const m = document.querySelector('.app.r27 > :is(.main,.th)').getBoundingClientRect(); return { left: m.left, right: m.right, sw: document.documentElement.scrollWidth, w: innerWidth }; })()`);
    assert.ok(main.left < 40 && main.sw <= main.w, J(main));

    // Cmd+\ brings it back at 320, and folds it again.
    await app.run(SIDEBAR_KEY());
    await app.until(`${COL_W} === 320`);
    await app.run(SIDEBAR_KEY("ctrlKey"));
    await app.until(`document.querySelector('.app.r27').classList.contains('sb-off')`);

    // A short pull from the left edge snaps back; a long one opens it where let go.
    const PULL = `document.querySelector('.app.r27 > .sb-pull')`;
    const p = await app.run(centre(PULL));
    await drag(app, p, [[60, p[1]]]);
    await sleep(200);
    assert.equal(await app.run(`document.querySelector('.app.r27').classList.contains('sb-off')`), true, "a short pull stays folded");
    const p2 = await app.run(centre(PULL));
    await drag(app, p2, [[52 + 400, p2[1]]]);
    await app.until(`!document.querySelector('.app.r27').classList.contains('sb-off') && ${COL_W} === 400`);

    // The keyboard on the splitter: Shift+Left steps 48, Home folds it, Enter on the strip brings it back.
    assert.ok(await app.run(KEY(SPLIT, "ArrowLeft", { shiftKey: true })));
    await app.until(`${COL_W} === 352`);
    assert.ok(await app.run(KEY(SPLIT, "Home")));
    await app.until(`!!${PULL}`);
    await app.run(`${PULL}.click()`);
    await app.until(`${COL_W} === 352`);
    // A width chosen stays as the window is resized.
    await resize(1920);
    await app.until(`innerWidth === 1920`, 5_000);
    await sleep(100);
    assert.equal(await app.run(COL_W), 352, "a chosen width keeps its place in a wider window");
    await resize(1440);
    await app.until(`innerWidth === 1440 && ${COL_W} === 352`, 5_000);
    // Double-click forgets the width: a fifth of the window again, and following it.
    const s3 = await app.run(centre(SPLIT));
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: s3[0], y: s3[1], button: "left", buttons: 1, clickCount: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: s3[0], y: s3[1], button: "left", clickCount: 1 });
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: s3[0], y: s3[1], button: "left", buttons: 1, clickCount: 2 });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: s3[0], y: s3[1], button: "left", clickCount: 2 });
    await app.until(`${COL_W} === 288`);
    assert.equal(await app.run(KEPT), null, "the double-click forgets the kept width");
    await resize(1920);
    await app.until(`innerWidth === 1920 && ${COL_W} === 384`, 5_000);
    await resize(1440);
    await app.until(`innerWidth === 1440 && ${COL_W} === 288`, 5_000);
  } finally {
    await app.close();
  }
});

test("with no width chosen, folding and bringing the column back (Cmd+\\, a click on the strip, a pull let go where it began) keeps nothing and it follows the window; 0 on the edge forgets a chosen width", async (t) => {
  const app = await openApp({ width: 1440, signal: t.signal });
  try {
    const APP = `document.querySelector('.app.r27')`;
    const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
    const PULL = `document.querySelector('.app.r27 > .sb-pull')`;
    const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
    const KEPT = `localStorage.getItem('pill.sidebar.width.v1')`;
    const OFF = `${APP}.classList.contains('sb-off')`;
    const resize = (width, height = 900) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
    const toggle = () => app.run(SIDEBAR_KEY());
    /** Back open at the window's default, nothing kept, and following the window as it is resized. */
    const followsWindow = async (what) => {
      await app.until(`!${OFF} && ${COL_W} === 288`, 5_000);
      assert.equal(await app.run(KEPT), null, `${what}: no width kept`);
      await resize(1920);
      await app.until(`innerWidth === 1920 && ${COL_W} === 384`, 5_000);
      await resize(1440);
      await app.until(`innerWidth === 1440 && ${COL_W} === 288`, 5_000);
      assert.equal(await app.run(KEPT), null, `${what}: still no width kept`);
    };
    await app.until(`!!${SPLIT}`);
    assert.equal(await app.run(KEPT), null);
    assert.equal(await app.run(COL_W), 288);
    assert.equal(await app.run(`${SPLIT}.getAttribute('aria-keyshortcuts').split(' ').includes('0')`), true, "the edge says 0 resets it");

    // In words the member has touched the key is the field's (M1): Cmd+\ pressed in Home's composer, once a key was typed
    // there, leaves the column open.
    await app.until(`(document.querySelector('#msg')?.focus(), ${IN_FIELD})`);
    assert.ok(await app.run(KEY("document.querySelector('#msg')", "a")));
    await app.until(`!document.querySelector('#msg')?.closest('[data-autofocused]')`, 5_000);
    assert.ok(await app.run(KEY("document.querySelector('#msg')", "\\", { metaKey: true })));
    await sleep(200);
    assert.equal(await app.run(OFF), false, "Cmd+\\ in touched words folds nothing");

    // Cmd+\ folds it and brings it back at the default.
    await toggle();
    await app.until(OFF);
    await toggle();
    await followsWindow("Cmd+\\");

    // Folded, a click on the strip (a pointer's press and release in place) brings it back the same way.
    await toggle();
    await app.until(`!!${PULL}`);
    const p = await app.run(centre(PULL));
    await mouse(app, "mouseMoved", p);
    await mouse(app, "mousePressed", p, 1);
    await mouse(app, "mouseReleased", p);
    await followsWindow("a click on the strip");

    // Folded, a pull out past the click's slop and back to where it began, let go there: a click after all.
    await toggle();
    await app.until(`!!${PULL}`);
    const q = await app.run(centre(PULL));
    await drag(app, q, [[q[0] + 40, q[1]], q]);
    await followsWindow("a pull let go where it began");

    // A width chosen (by the keyboard on the edge), then 0 on the edge forgets it: the default again, following the window.
    assert.ok(await app.run(KEY(SPLIT, "ArrowRight")));
    await app.until(`${COL_W} === 304`);
    assert.equal(await app.run(KEPT), "304");
    // Cmd or Ctrl with 0 is the browser's zoom reset, not the edge's.
    assert.ok(await app.run(KEY(SPLIT, "0", { ctrlKey: true })));
    await sleep(150);
    assert.equal(await app.run(KEPT), "304", "Ctrl+0 leaves the width chosen");
    assert.ok(await app.run(KEY(SPLIT, "0")));
    await followsWindow("0 on the edge");
    // A pull let go where it began with a width chosen still opens it at that width, kept.
    assert.ok(await app.run(KEY(SPLIT, "ArrowRight")));
    await app.until(`${COL_W} === 304`);
    await toggle();
    await app.until(`!!${PULL}`);
    const r = await app.run(centre(PULL));
    await drag(app, r, [[r[0] + 40, r[1]], r]);
    await app.until(`!${OFF} && ${COL_W} === 304`, 5_000);
    assert.equal(await app.run(KEPT), "304");
  } finally {
    await app.close();
  }
});

/** Home's words: the composer's field, and whether it holds the focus untouched, as it took it on its own. */
const MSG = `document.querySelector('#msg')`;
const UNTOUCHED = `(() => { const m = ${MSG}; return !!m && m.contains(document.activeElement) && !!m.closest('[data-autofocused]'); })()`;
/**
 * Cmd+\ (`ctrlKey`: Ctrl+\) pressed in Home's words as a hand presses it: the modifier goes down first, then the
 * backslash, then both come up. Sent to the words themselves, never blurred first.
 */
const CHORD_IN_MSG = (mod = "metaKey") => {
  const held = mod === "metaKey" ? "Meta" : "Control";
  return `(() => {
    const m = ${MSG};
    if (!m) return false;
    const ev = (type, key, code, mods) => m.dispatchEvent(new KeyboardEvent(type, { key, code, ...mods, bubbles: true, cancelable: true }));
    ev('keydown', '${held}', '${held}Left', { ${mod}: true });
    ev('keydown', '\\\\', 'Backslash', { ${mod}: true });
    ev('keyup', '\\\\', 'Backslash', { ${mod}: true });
    ev('keyup', '${held}', '${held}Left', {});
    return true;
  })()`;
};
/** The iPad app's own key command for the sidebar (`pill:shortcut`, MainViewController.swift). */
const BRIDGE_SIDEBAR = `window.dispatchEvent(new CustomEvent('pill:shortcut', { detail: { action: 'sidebar' } }))`;

test("Cmd+\\ and Ctrl+\\ pressed in Home's words while they still hold the focus untouched, as they took it on their own, fold the column and bring it back; the words keep the focus, still untouched", async (t) => {
  const app = await openApp({ width: 1440, hover: true, signal: t.signal });
  try {
    const APP = `document.querySelector('.app.r27')`;
    const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
    const COL_W = `Math.round(document.querySelector('.app.r27 > .col')?.getBoundingClientRect().width ?? 0)`;
    const OFF = `${APP}.classList.contains('sb-off')`;
    const STATE = `(() => { const a = document.activeElement; return { off: ${OFF}, active: a ? a.tagName + '#' + a.id + '.' + String(a.className).slice(0, 30) : null, untouched: ${UNTOUCHED} }; })()`;
    const untouched = async (what) => assert.equal(await app.run(UNTOUCHED), true, `${what}: ${J(await app.run(STATE))}`);
    /** One chord in the words: the column folds (or comes back), and the words are as they were. */
    const chord = async (mod, off, what) => {
      assert.ok(await app.run(CHORD_IN_MSG(mod)));
      await app.until(off ? OFF : `!${OFF}`, 5_000).catch(async (e) => {
        throw new Error(`${what}: ${e.message}: ${J(await app.run(STATE))}`);
      });
      await untouched(what);
      await sleep(120);
    };
    await app.until(`!!${SPLIT}`);
    await app.until(UNTOUCHED, 10_000).catch(async (e) => {
      throw new Error(`Home's words took the focus on their own: ${e.message}: ${J(await app.run(STATE))}`);
    });
    assert.equal(await app.run(OFF), false);

    // On a fresh Home, again and again, Cmd and Ctrl alike.
    for (let i = 0; i < 3; i++) {
      await chord("metaKey", true, `Cmd+\\ folds (${i})`);
      await chord("metaKey", false, `Cmd+\\ brings it back (${i})`);
    }
    await chord("ctrlKey", true, "Ctrl+\\ folds");
    await chord("ctrlKey", false, "Ctrl+\\ brings it back");
    await app.until(`${COL_W} === 288`, 5_000);

    // Pushed in on its edge until it folds, the words never left: the key brings it back from there, and folds it again.
    const s = await app.run(centre(SPLIT));
    await drag(app, s, [[52 + 150, s[1]], [30, s[1]]]);
    await app.until(`${OFF} && !!document.querySelector('.app.r27 > .sb-pull')`, 5_000);
    await untouched("a drag on the edge leaves the words as they were");
    for (let i = 0; i < 2; i++) {
      await chord("metaKey", false, `after the drag, Cmd+\\ brings it back (${i})`);
      await chord("metaKey", true, `after the drag, Cmd+\\ folds it (${i})`);
    }
    await chord("ctrlKey", false, "after the drag, Ctrl+\\ brings it back");
    await chord("ctrlKey", true, "after the drag, Ctrl+\\ folds it");
    await chord("metaKey", false, "and Cmd+\\ once more");
  } finally {
    await app.close();
  }
});

/**
 * Cmd+Shift+\ (`ctrlKey`: Ctrl+Shift+\) as a hand presses it, the split pane's chord: the modifier and Shift go down,
 * then the backslash (`key`: what the layout gives with Shift, `|` on a US keyboard), then all come up. Sent to `target`
 * (Home's words, never blurred first, or the window itself).
 */
const SHIFT_CHORD = (target, mod = "metaKey", key = "|") => {
  const held = mod === "metaKey" ? "Meta" : "Control";
  return `(() => {
    const t = ${target};
    if (!t) return false;
    const ev = (type, key, code, mods) => t.dispatchEvent(new KeyboardEvent(type, { key, code, ...mods, bubbles: true, cancelable: true }));
    ev('keydown', '${held}', '${held}Left', { ${mod}: true });
    ev('keydown', 'Shift', 'ShiftLeft', { ${mod}: true, shiftKey: true });
    ev('keydown', ${J(key)}, 'Backslash', { ${mod}: true, shiftKey: true });
    ev('keyup', ${J(key)}, 'Backslash', { ${mod}: true, shiftKey: true });
    ev('keyup', 'Shift', 'ShiftLeft', { ${mod}: true });
    ev('keyup', '${held}', '${held}Left', {});
    return true;
  })()`;
};

test("Cmd+Shift+\\ and Ctrl+Shift+\\ on Home, where no split can open, never fold the column: not from the window, nor from Home's untouched words", async (t) => {
  const app = await openApp({ width: 1440, hover: true, signal: t.signal });
  try {
    const APP = `document.querySelector('.app.r27')`;
    const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
    const OFF = `${APP}.classList.contains('sb-off')`;
    const STATE = `(() => { const a = document.activeElement; return { off: ${OFF}, hash: location.hash, split: window.__pill?.split?.state().shown ?? null, active: a ? a.tagName + '#' + a.id + '.' + String(a.className).slice(0, 30) : null, untouched: ${UNTOUCHED} }; })()`;
    await app.until(`!!${SPLIT}`);
    await app.until(UNTOUCHED, 10_000).catch(async (e) => {
      throw new Error(`Home's words took the focus on their own: ${e.message}: ${J(await app.run(STATE))}`);
    });
    assert.equal(await app.run(OFF), false);
    // Home: no thread in a first pane for a second to open beside (`openSplitPicker`: `primary` and `canSplitPane`), so
    // the split's own handler (App.tsx) leaves the chord to fall through to the window's other listeners.
    assert.equal(await app.run(`(() => { const s = window.__pill?.split?.state(); return !s || !s.primary || !s.can; })()`), true, J(await app.run(STATE)));

    for (const [target, where] of [["window", "the window"], [MSG, "Home's untouched words"]]) {
      for (const mod of ["metaKey", "ctrlKey"]) {
        for (const key of ["|", "\\"]) {
          const what = `${mod === "metaKey" ? "Cmd" : "Ctrl"}+Shift+${key === "|" ? "\\ (|)" : "\\"} on ${where}`;
          assert.ok(await app.run(SHIFT_CHORD(target, mod, key)), what);
          await sleep(200);
          const state = await app.run(STATE);
          assert.equal(state.off, false, `${what} folds nothing: ${J(state)}`);
          assert.equal(state.untouched, true, `${what} leaves the words untouched: ${J(state)}`);
          assert.notEqual(state.split, true, `${what} opens no split: ${J(state)}`);
        }
      }
    }

    // The same words still fold the column by Cmd+\ and Ctrl+\ without Shift: the shortcut was listening all along.
    assert.ok(await app.run(CHORD_IN_MSG("metaKey")));
    await app.until(OFF, 5_000).catch(async (e) => {
      throw new Error(`Cmd+\\ after the Shift chords: ${e.message}: ${J(await app.run(STATE))}`);
    });
    assert.ok(await app.run(CHORD_IN_MSG("ctrlKey")));
    await app.until(`!${OFF}`, 5_000).catch(async (e) => {
      throw new Error(`Ctrl+\\ after the Shift chords: ${e.message}: ${J(await app.run(STATE))}`);
    });
  } finally {
    await app.close();
  }
});

test("the iPad app's sidebar command folds the column from Home's untouched words, and never once a key was typed in them", async (t) => {
  const app = await openApp({ width: 1440, hover: true, signal: t.signal });
  try {
    const APP = `document.querySelector('.app.r27')`;
    const OFF = `${APP}.classList.contains('sb-off')`;
    const STATE = `(() => { const a = document.activeElement; return { off: ${OFF}, active: a ? a.tagName + '#' + a.id : null, untouched: ${UNTOUCHED} }; })()`;
    await app.until(`!!document.querySelector('.app.r27 > .sb-split')`);
    await app.until(UNTOUCHED, 10_000).catch(async (e) => {
      throw new Error(`Home's words took the focus on their own: ${e.message}: ${J(await app.run(STATE))}`);
    });
    for (const off of [true, false]) {
      await app.run(BRIDGE_SIDEBAR);
      await app.until(off ? OFF : `!${OFF}`, 5_000).catch(async (e) => {
        throw new Error(`the iPad's command (${off ? "fold" : "back"}): ${e.message}: ${J(await app.run(STATE))}`);
      });
      assert.equal(await app.run(UNTOUCHED), true, `still untouched: ${J(await app.run(STATE))}`);
      // Past the bridge's once-per-press window (DEDUPE_MS).
      await sleep(200);
    }

    // A key typed in the words: they are the member's, and the command is theirs.
    assert.ok(await app.run(KEY(MSG, "a")));
    await app.until(`!${MSG}.closest('[data-autofocused]') && ${MSG}.contains(document.activeElement)`, 5_000);
    await app.run(BRIDGE_SIDEBAR);
    await sleep(300);
    assert.equal(await app.run(OFF), false, `the iPad's command in touched words folds nothing: ${J(await app.run(STATE))}`);
  } finally {
    await app.close();
  }
});

/** A key pressed through the browser itself (CDP), as a hand presses it: trusted, so the editor's own handling runs. */
async function press(app, key, code, vk, modifiers = 0) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
}
/** Ctrl held (CDP `modifiers` 2) for `key`: Control goes down first and comes up last. */
async function ctrlChord(app, key, code, vk) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await press(app, key, code, vk, 2);
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 0 });
}

test("a kept draft in Home's untouched words, edited by a chord the editor makes itself (Ctrl+Backspace, a cut), is the member's: Cmd+\\ and Ctrl+\\ then fold nothing", async (t) => {
  const app = await openApp({ width: 1440, hover: true, signal: t.signal });
  try {
    const APP = `document.querySelector('.app.r27')`;
    const OFF = `${APP}.classList.contains('sb-off')`;
    const WORDS = `(${MSG}?.textContent ?? '')`;
    const STATE = `(() => { const a = document.activeElement; return { off: ${OFF}, active: a ? a.tagName + '#' + a.id : null, untouched: ${UNTOUCHED}, words: ${WORDS}, kept: localStorage.getItem('pill:draft:new:home') }; })()`;
    const DRAFT = "Keep this draft safe";
    /** Home opened afresh with `DRAFT` kept for its words: they take the focus on their own, the draft in them, untouched. */
    const freshWithDraft = async (what) => {
      await app.until(`!!document.querySelector('.app.r27 > .sb-split')`);
      await app.run(`localStorage.setItem('pill:draft:new:home', ${J(DRAFT)}); sessionStorage.clear(); window.__before = true; location.reload(); true`);
      await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.app.r27 > .sb-split')`, 30_000);
      await app.until(`${UNTOUCHED} && ${WORDS} === ${J(DRAFT)}`, 15_000).catch(async (e) => {
        throw new Error(`${what}: the kept draft in untouched words: ${e.message}: ${J(await app.run(STATE))}`);
      });
      assert.equal(await app.run(OFF), false, what);
    };
    /** The words are the member's now, the focus still in them, and neither chord folds the column. */
    const theirs = async (what) => {
      await app.until(`!${MSG}.closest('[data-autofocused]') && ${MSG}.contains(document.activeElement)`, 5_000).catch(async (e) => {
        throw new Error(`${what} clears the mark: ${e.message}: ${J(await app.run(STATE))}`);
      });
      for (const mod of ["metaKey", "ctrlKey"]) {
        assert.ok(await app.run(CHORD_IN_MSG(mod)));
        await sleep(250);
        assert.equal(await app.run(OFF), false, `after ${what}, ${mod === "metaKey" ? "Cmd" : "Ctrl"}+\\ folds nothing: ${J(await app.run(STATE))}`);
      }
    };

    // Ctrl+Backspace: the editor cancels the browser's `beforeinput` and takes the word off itself, so no `input` follows.
    await freshWithDraft("Ctrl+Backspace");
    await ctrlChord(app, "Backspace", "Backspace", 8);
    await app.until(`${WORDS} !== ${J(DRAFT)}`, 5_000).catch(async (e) => {
      throw new Error(`Ctrl+Backspace takes a word off: ${e.message}: ${J(await app.run(STATE))}`);
    });
    await theirs("Ctrl+Backspace");

    // Ctrl+A then Ctrl+X: selecting is no edit, so the words are still untouched; the cut (cancelled by the editor, which
    // takes the words off itself) makes them the member's.
    await freshWithDraft("a cut");
    await ctrlChord(app, "a", "KeyA", 65);
    await sleep(150);
    assert.equal(await app.run(UNTOUCHED), true, `Ctrl+A changes nothing: ${J(await app.run(STATE))}`);
    await ctrlChord(app, "x", "KeyX", 88);
    await app.until(`${WORDS} !== ${J(DRAFT)}`, 5_000).catch(async (e) => {
      throw new Error(`Ctrl+X cuts the words: ${e.message}: ${J(await app.run(STATE))}`);
    });
    await theirs("a cut");
  } finally {
    await app.close();
  }
});

test("asks are approved by their tick, a Shift range or a sweep: one Undo takes back each, and a sweep never takes an ask the member answers himself", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const asker = app.world.threads[0];
    // Two plain approvals and one that deletes, raised together, in one group of Needs you.
    const raise = (title, action) => cmdAs(app.hub, "ask.raise", { thread: asker, title, context: `A service on dev needs a restart before the demo; approving restarts it once and nothing else changes.`, parts: [{ kind: "approve", action, does: "One service, briefly", where: "dev", undo: "Start it again" }] }, asker);
    for (const [title, action] of [["Restart the worker", "Restart the worker"], ["Delete the build cache", "Delete the build cache"], ["Restart the scheduler", "Restart the scheduler"]]) raise(title, action);
    const askId = (title) => rows(app.hub, "ask").find((a) => a.title === title)?.id;
    const askState = (id) => rows(app.hub, "ask").find((a) => a.id === id)?.state;
    // Home's Needs you lists every project's asks: three recommended ones in the demo (one of them a Home thread's).
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);

    // ---- Ticks in a run, and a Shift range: three more plain approvals, every one answered from its row's tick
    for (const title of ["Restart the cache", "Restart the queue", "Restart the mailer"]) raise(title, title);
    const runIds = ["Restart the cache", "Restart the queue", "Restart the mailer"].map(askId);
    assert.ok(runIds.every(Boolean), "the three more raised");
    const TK = (id) => `document.querySelector('.main ul.akrl > li[data-ask-id="${id}"]')`;
    // A press on a tick counts once its row has held its place a while (focusQueue.ts, HOLD): wait for that, as a person
    // does, rather than a fixed sleep (the list may lay itself out again after its groups unfold).
    const pressable = (id) => app.until(`__pillFocus.pressCounts('row:' + ${J(id)}, performance.now())`, 10_000);
    const unfold = `(() => { for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return true; })()`;
    await app.until(`${unfold} && ${J(runIds)}.every((id) => !!document.querySelector('.main ul.akrl > li[data-ask-id="' + id + '"] > .apr'))`, 20_000);
    const run = await app.run(`[...document.querySelectorAll('.main ul.akrl > li[data-ask-id]')].map((li) => li.dataset.askId).filter((id) => ${J(runIds)}.includes(id))`);
    const answered = (ids, what) => eventually(() => ids.every((id) => askState(id) !== "open"), what, 15_000);
    const reopened = (ids, what) => eventually(() => ids.every((id) => askState(id) === "open"), what, 15_000);
    const undo = async (ids) => {
      await app.until(`!!document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-a[data-undo]')`);
      await app.run(`document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-a[data-undo]').click()`);
      await reopened(ids, "Undo took every one back");
      await app.until(`${J(ids)}.every((id) => !!document.querySelector('.main ul.akrl > li[data-ask-id="' + id + '"] > .apr'))`, 15_000);
      // Back with Undo, the rows moved under the pointer: a press counts again once they have been in place a while.
      await sleep(500);
    };
    // A tick, then another: one toast, one Undo takes both back.
    await sleep(500);
    await pressable(run[0]);
    await app.run(`${TK(run[0])}.querySelector(':scope > .apr').click()`);
    await answered([run[0]], "the first ticked");
    await app.until(`!${TK(run[0])}`);
    await sleep(500);
    await pressable(run[1]);
    await app.run(`${TK(run[1])}.querySelector(':scope > .apr').click()`);
    await answered([run[1]], "the second ticked");
    await app.until(`(document.querySelector('.u-toast-item[data-toast="asks-undo"]:not([data-leaving]) .u-toast-t')?.textContent ?? '') === 'Approved 2 asks'`);
    await undo(run.slice(0, 2));
    // A tick, then Shift+click further down: the range runs from where the first stood, though it has left the list.
    await pressable(run[0]);
    await app.run(`${TK(run[0])}.querySelector(':scope > .apr').click()`);
    await answered([run[0]], "the anchor ticked");
    await app.until(`!${TK(run[0])}`);
    await sleep(500);
    await pressable(run[2]);
    await app.run(`${TK(run[2])}.querySelector(':scope > .apr').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true, detail: 1 }))`);
    await answered(run.slice(0, 3), "the Shift range from the gone anchor");
    await undo(run.slice(0, 3));

    // ---- Every other group: the tick has its own slot, in sight, and it is what a pointer at it hits.
    const mine = ["Restart the worker", "Delete the build cache", "Restart the scheduler"].map(askId);
    assert.ok(mine.every(Boolean), "the three asks raised");
    const LI = (id) => `document.querySelector('.main .gp:not([data-batch]) ul.al > li[data-ask-id="${id}"]')`;
    const openGroups = `(() => { for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return true; })()`;
    await app.until(`${openGroups} && ${J(mine)}.every((id) => !!document.querySelector('.main ul.al > li[data-ask-id="' + id + '"] > .apr'))`, 20_000);
    for (const id of mine) {
      const t = await app.run(`(() => { const b = ${LI(id)}.querySelector(':scope > .apr'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { w: r.width, h: r.height, hit: !!hit && b.contains(hit), inRa: !!b.closest('.ra') }; })()`);
      assert.ok(t.w >= 24 && t.h >= 24 && t.hit && !t.inRa, `the tick is in sight and hit: ${J(t)}`);
    }
    // Swept with the mouse from the first of the three to the last: the deleting one is never lit and never answered.
    const order = await app.run(`[...document.querySelectorAll('.main ul.al > li[data-ask-id]')].map((li) => li.dataset.askId).filter((id) => ${J(mine)}.includes(id))`);
    const risky = askId("Delete the build cache");
    await app.run(`${LI(order[0])}.scrollIntoView({ block: 'center' })`);
    const s0 = await app.run(centre(`${LI(order[0])}.querySelector(':scope > .apr')`));
    const s1 = await app.run(centre(`${LI(order[2])}.querySelector(':scope > .apr')`));
    const end = await drag(app, s0, [s1], { hold: true });
    const safe = mine.filter((id) => id !== risky);
    await app.until(`${J(safe)}.every((id) => !!document.querySelector('.main ul.al > li.swept[data-ask-id="' + id + '"]'))`);
    assert.equal(await app.run(`${LI(risky)}.classList.contains('swept')`), false, "the deleting ask is not lit");
    await mouse(app, "mouseReleased", end);
    await eventually(() => safe.every((id) => askState(id) !== "open"), "the two plain approvals answered", 15_000);
    await sleep(1_000);
    assert.equal(askState(risky), "open", "a sweep never answers an ask that deletes");
    // Its own tick, alone, still answers it.
    await pressable(risky);
    await app.run(`${LI(risky)}.querySelector(':scope > .apr').click()`);
    await eventually(() => askState(risky) !== "open", "the deleting ask answered by its own tick", 15_000);
  } finally {
    await app.close();
  }
});
