// Copy and Fork from here (`thread.fork`), against a real hub: Copy on the member's message and on a reply (the check
// for a moment in its place), Fork from a reply, from a message and from the thread's More, each opening the fork,
// which holds the conversation and names where it came from and goes on after it; a settled thread forked, Edit gone.
// Every Fork asks "Fork thread?" first: Cancel and Escape make nothing and keep nothing, the box starting clear each
// time; "Never show this again" ticked on a fork made is kept on the device, and the next Fork (a reload after too)
// goes at once. The confirm open at desktop, tablet and phone, Dark and Light: layout-lint's audit and floors find
// nothing on it, its box's line a finger's 44px.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the page put on the clipboard: the Clipboard API stood in for, so a headless page needs no permission. */
const CLIP = `(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } }); return true; })()`;
const hash = `location.hash`;

// The confirm: its words, its box, its buttons.
const SKIP = "pill.fork.skip_confirm";
const CONFIRM = `document.querySelector('.u-confirm')`;
const BOX = `${CONFIRM}?.querySelector('.ma-fork-skip input[type=checkbox]')`;
const button = (word) => `[...(${CONFIRM}?.querySelectorAll('.u-sheet-f button') ?? [])].find((b) => b.textContent.trim() === ${J(word)})`;
const forks = (hub, source) => rows(hub, "thread").filter((t) => t.parent?.thread === source && t.parent?.as === "fork");
async function confirmShown(app, what) {
  await app.until(`!!${CONFIRM} && ${CONFIRM}.textContent.includes('Fork thread?')`, 5_000);
  const c = await app.run(`({ lead: ${CONFIRM}.querySelector('.u-sheet-d')?.textContent.trim(), box: ${BOX}?.checked, label: ${CONFIRM}.querySelector('.ma-fork-skip')?.textContent.trim(), buttons: [...${CONFIRM}.querySelectorAll('.u-sheet-f button')].map((b) => b.textContent.trim()), why: !!${CONFIRM}.querySelector('.u-note.fault') })`);
  assert.deepEqual([c.box, c.label, c.buttons, c.why], [false, "Never show this again", ["Cancel", "Fork thread"], false], `${what}: the confirm, its box clear`);
  return c;
}
const escape = async (app) => {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
};
const moreFork = async (app) => {
  await app.run(`document.querySelector('.th header [aria-label=More]').click()`);
  await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === 'Fork thread')`, 5_000);
  await app.run(`[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === 'Fork thread').click()`);
};

/** A Home thread with one finished turn, open on the screen. */
async function threadWithReply(app, title, words) {
  const thread = cmd(app.hub, "thread.create", { title, harness: "claude-code" }).result.output.row.id;
  cmd(app.hub, "thread.send", { thread, text: words });
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('.th .ag .ag-tl')`, 90_000);
  return thread;
}

test("Copy and Fork from here, against a real hub", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    step("a thread with the member's words and a finished reply");
    const source = await threadWithReply(app, "Release notes plan", "Draft the release notes");
    await app.run(CLIP);

    step("the member's message: Copy, Edit and Fork from here");
    const row = `document.querySelector('.th .me .me-tl')`;
    assert.deepEqual(await app.run(`[...${row}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`), ["Copy message", "Edit message", "Fork thread from here"]);
    await app.run(`${row}.querySelector('.me-copy').click()`);
    await app.until(`window.__copied.length === 1`);
    assert.equal(await app.run(`window.__copied[0]`), "Draft the release notes");
    assert.equal(await app.run(`${row}.querySelector('.me-copy').getAttribute('aria-label')`), "Copied");
    assert.equal(await app.run(`${row}.querySelector('.me-copy use').getAttribute('href')`), "#i-check");
    await app.until(`${row}.querySelector('.me-copy').getAttribute('aria-label') === 'Copy message'`, 4_000);

    step("the finished reply: Copy its words, Fork from where it ended");
    const reply = `document.querySelector('.th .ag .ag-tl')`;
    assert.deepEqual(await app.run(`[...${reply}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`), ["Copy reply", "Fork thread from here"]);
    await app.run(`${reply}.querySelector('.ma-copy').click()`);
    await app.until(`window.__copied.length === 2`);
    const copied = await app.run(`window.__copied[1]`);
    const shown = await app.run(`[...document.querySelectorAll('.th .ag .txb')].map((b) => b.textContent).join(' ')`);
    assert.ok(copied.trim().length > 0, "the reply's words");
    for (const word of copied.split(/\s+/).filter((w) => /^[A-Za-z]{5,}$/.test(w)).slice(0, 5)) assert.ok(shown.includes(word), `${word} is in the reply as drawn`);

    step("Fork from the reply asks first: Cancel, Escape, the box ticked then Cancel, all make nothing and keep nothing");
    const before = await app.run(hash);
    await app.run(`localStorage.removeItem(${J(SKIP)})`);
    const replyFork = `${reply}.querySelector('.ma-fork')`;
    await app.run(`(${replyFork}.focus(), ${replyFork}.click(), true)`);
    const c = await confirmShown(app, "from the reply");
    assert.equal(c.lead, "Starts a new thread with the conversation up to this point.");
    await app.run(`${button("Cancel")}.click()`);
    await app.until(`!${CONFIRM}`, 5_000);
    await app.until(`document.activeElement === ${replyFork}`, 3_000).catch(() => assert.fail("Cancel gives the focus back to the reply's Fork"));
    await app.run(`(${replyFork}.focus(), ${replyFork}.click(), true)`);
    await confirmShown(app, "again");
    await app.run(`${BOX}.click()`);
    await app.until(`${BOX}.checked === true`, 2_000);
    await escape(app);
    await app.until(`!${CONFIRM}`, 5_000);
    await app.until(`document.activeElement === ${replyFork}`, 3_000).catch(() => assert.fail("Escape gives the focus back to the reply's Fork"));
    await app.run(`${reply}.querySelector('.ma-fork').click()`);
    await confirmShown(app, "after a ticked box was let go with Escape");
    await app.run(`${BOX}.click()`);
    await app.run(`${button("Cancel")}.click()`);
    await app.until(`!${CONFIRM}`, 5_000);
    await sleep(500);
    assert.equal(await app.run(hash), before, "still on the source");
    assert.equal(forks(app.hub, source).length, 0, "no fork made");
    assert.equal(await app.run(`localStorage.getItem(${J(SKIP)})`), null, "nothing kept");

    step("the confirm open, its box ticked, then another thread opened: it goes, keeps nothing, and never comes back open");
    const other = cmd(app.hub, "thread.create", { title: "Another plan", harness: "claude-code" }).result.output.row.id;
    await app.run(`${reply}.querySelector('.ma-fork').click()`);
    await confirmShown(app, "before moving away");
    await app.run(`${BOX}.click()`);
    await app.until(`${BOX}.checked === true`, 2_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(other)} } })`);
    await app.until(`location.hash.includes(${J(other)}) && !!document.querySelector('.th header')`, 20_000);
    await sleep(500);
    assert.equal(await app.run(`!!${CONFIRM}`), false, "no confirm on the other thread");
    assert.equal(await app.run(`localStorage.getItem(${J(SKIP)})`), null, "its ticked box kept nothing");
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(source)} } })`);
    await app.until(`location.hash.includes(${J(source)}) && !!document.querySelector('.th .ag .ag-tl')`, 20_000);
    await sleep(500);
    assert.equal(await app.run(`!!${CONFIRM}`), false, "none back on the source");
    assert.equal(forks(app.hub, source).length, 0, "still no fork made");

    step("Fork from the reply, confirmed with the box clear, opens the fork, which holds the conversation and names its source");
    await app.run(`${reply}.querySelector('.ma-fork').click()`);
    await confirmShown(app, "from the reply");
    await app.run(`${button("Fork thread")}.click()`);
    await app.until(`location.hash !== ${J(before)} && !location.hash.includes(${J(source)})`, 20_000);
    await app.until(`!${CONFIRM}`, 5_000);
    assert.equal(await app.run(`localStorage.getItem(${J(SKIP)})`), null, "a clear box keeps nothing");
    await app.until(`document.querySelector('.th .th-fork')?.textContent.includes('Forked from Release notes plan')`, 20_000);
    assert.match(await app.run(`document.querySelector('.th header h1')?.textContent ?? ''`), /Release notes plan \(fork\)/);
    assert.ok(await app.run(`[...document.querySelectorAll('.th .me')].some((m) => m.textContent.includes('Draft the release notes'))`), "the member's words came with it");
    assert.ok(await app.run(`!!document.querySelector('.th .ag')`), "and the reply");
    const fork = rows(app.hub, "thread").find((t) => t.parent?.thread === source && t.parent?.as === "fork");
    assert.ok(fork, "a fork of the source");
    assert.ok(fork.forked_from_seq > 0);

    step("the fork goes on after the copy");
    cmd(app.hub, "thread.send", { thread: fork.id, text: "Now the outro" });
    await app.until(`[...document.querySelectorAll('.th .me')].some((m) => m.textContent.includes('Now the outro')) && document.querySelectorAll('.th .ag .ag-tl').length >= 2`, 90_000);

    step("its line opens the thread it came from");
    await app.run(`document.querySelector('.th .th-fork-l').click()`);
    await app.until(`location.hash.includes(${J(source)})`, 10_000);

    step("Fork from the member's message still asks; ticked and confirmed, it keeps it alone and is kept on the device");
    await app.until(`!!document.querySelector('.th .me .me-fork')`, 20_000);
    await app.run(`document.querySelector('.th .me .me-fork').click()`);
    await confirmShown(app, "from the message");
    await app.run(`${BOX}.click()`);
    await app.until(`${BOX}.checked === true`, 2_000);
    await app.run(`${button("Fork thread")}.click()`);
    await app.until(`!location.hash.includes(${J(source)}) && !!document.querySelector('.th .th-fork')`, 20_000);
    await app.until(`!${CONFIRM}`, 5_000);
    assert.equal(await app.run(`localStorage.getItem(${J(SKIP)})`), "1", "Never show this again, kept");
    const atMessage = forks(app.hub, source).sort((a, b) => (b.created_rev ?? 0) - (a.created_rev ?? 0))[0];
    assert.ok(atMessage && atMessage.id !== fork.id);
    await app.until(`[...document.querySelectorAll('.th .me')].some((m) => m.textContent.includes('Draft the release notes'))`, 20_000);
    assert.equal(await app.run(`document.querySelectorAll('.th .ag').length`), 0, "no reply: the fork was cut at the message");

    step("More, Fork thread: the whole thread, at once now, no confirm");
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(source)} } })`);
    await app.until(`location.hash.includes(${J(source)}) && !!document.querySelector('.th .ag .ag-tl')`, 20_000);
    const count = rows(app.hub, "thread").filter((t) => t.parent?.as === "fork").length;
    await moreFork(app);
    await app.until(`!location.hash.includes(${J(source)})`, 20_000);
    assert.equal(await app.run(`!!${CONFIRM}`), false, "no confirm");
    assert.equal(rows(app.hub, "thread").filter((t) => t.parent?.as === "fork").length, count + 1);

    step("after a reload too: More, Fork thread goes at once");
    await app.run(`(location.reload(), true)`);
    await sleep(800);
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(source)} } })`);
    await app.until(`location.hash.includes(${J(source)}) && !!document.querySelector('.th .ag .ag-tl')`, 20_000);
    await moreFork(app);
    await app.until(`!location.hash.includes(${J(source)})`, 20_000);
    assert.equal(await app.run(`!!${CONFIRM}`), false, "no confirm after a reload");
    assert.equal(rows(app.hub, "thread").filter((t) => t.parent?.as === "fork").length, count + 2);

    step("a settled thread: Copy and Fork from here, Edit gone");
    cmd(app.hub, "thread.archive", { thread: source });
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(source)} } })`);
    await app.until(`location.hash.includes(${J(source)}) && !!document.querySelector('.th .me .me-tl')`, 20_000);
    await sleep(500);
    assert.deepEqual(await app.run(`[...document.querySelector('.th .me .me-tl').querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`), ["Copy message", "Fork thread from here"]);
  } finally {
    await app.close();
  }
});

/**
 * The confirm's own elements marked for layout-lint's findings: a class first on each (layout-lint names an element by
 * its tag and first two classes, `input.fcx`), so every finding on the confirm or anything in it, its box and its line
 * too, is told from the page's under it, whatever words it carries. `false` takes the mark off.
 */
const MARK = "fcx";
const mark = (on) =>
  `(() => { const c = document.querySelector('.u-confirm'); if (!c) return 0; const all = [c, ...c.querySelectorAll('*')]; for (const e of all) { const k = (e.getAttribute('class') || '').split(/\\s+/).filter((x) => x && x !== ${J(MARK)}); e.setAttribute('class', (${on ? `[${J(MARK)}, ...k]` : "k"}).join(' ')); } return all.length; })()`;
const onConfirm = (x) => new RegExp(`\\.${MARK}\\b`).test(J(x));

/** layout-lint's own checks (spacing, overflow, contrast, finger floors), read out of layout-lint.mjs by their text. */
function lintChecks() {
  const src = readFileSync(join(here, "layout-lint.mjs"), "utf8");
  const body = (start, end = "})()`;") => {
    const i = src.indexOf(start);
    assert.ok(i >= 0, `layout-lint.mjs has ${start}`);
    const from = i + start.length;
    const to = src.indexOf(end, from);
    return src.slice(from, to + end.length - 2);
  };
  const audit = new Function(`return \`${body("const AUDIT_EXPR = `")}\`;`)();
  const floors = new Function("phone", `return \`${body("const FLOORS_EXPR = (phone) => `")}\`;`);
  return { audit, floors };
}

for (const [width, height, finger] of [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
]) {
  test(`"Fork thread?" open at ${width}, in Dark and Light: layout-lint finds nothing on it, its box a finger's line`, { timeout: 180_000 }, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    const lint = lintChecks();
    const phone = width <= 600;
    try {
      if (finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      }
      const thread = cmd(app.hub, "thread.create", { title: "Quarterly plan", harness: "claude-code" }).result.output.row.id;
      for (const mode of ["ink", "paper"]) {
        const tag = `${width} ${mode}`;
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        await app.run(`localStorage.removeItem(${J(SKIP)})`);
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
        await app.until(`location.hash.includes(${J(thread)}) && !!document.querySelector('.th header [aria-label=More]')`, 20_000);
        const more = `document.querySelector('.th header [aria-label=More]')`;
        await app.run(`(${more}.focus(), true)`);
        await moreFork(app);
        const c = await confirmShown(app, tag);
        assert.equal(c.lead, "Starts a new thread with a copy of this conversation.", `${tag}: the whole thread`);
        await sleep(600);
        for (const checked of [false, true]) {
          if (checked) {
            await app.run(`${BOX}.click()`);
            await app.until(`${BOX}.checked === true`, 2_000);
          }
          const issues = [];
          assert.ok((await app.run(mark(true))) > 5, `${tag}: the confirm's elements marked`);
          try {
            for (const x of await app.run(lint.audit)) issues.push(x);
            const floors = await app.run(lint.floors(phone));
            for (const x of floors.issues) issues.push(x);
            for (const x of floors.taps?.cut ?? []) issues.push({ rule: "touch-target-cut", detail: x.detail });
          } finally {
            await app.run(mark(false));
          }
          const mine = issues.filter(onConfirm);
          assert.deepEqual(mine, [], `${tag}${checked ? " ticked" : ""}: layout-lint on the confirm and all in it`);
        }
        const g = await app.run(`(() => { const l = ${CONFIRM}.querySelector('.ma-fork-skip').getBoundingClientRect(), b = ${BOX}.getBoundingClientRect(), s = ${CONFIRM}.getBoundingClientRect(); return { line: l.height, box: [b.width, b.height], inside: l.left >= s.left && l.right <= s.right && l.bottom <= s.bottom }; })()`);
        assert.deepEqual(g.box, [16, 16], `${tag}: a 16px box`);
        assert.ok(finger || phone ? g.line >= 44 : g.line >= 32, `${tag}: its line ${g.line}px tall`);
        assert.ok(g.inside, `${tag}: inside the confirm`);
        await app.run(`${button("Cancel")}.click()`);
        await app.until(`!${CONFIRM}`, 5_000);
        await app.until(`document.activeElement === ${more}`, 3_000).catch(() => assert.fail(`${tag}: Cancel gives the focus back to More`));
        assert.equal(await app.run(`localStorage.getItem(${J(SKIP)})`), null, `${tag}: Cancel keeps nothing, ticked or not`);
        await app.run(`(${more}.focus(), true)`);
        await moreFork(app);
        await confirmShown(app, `${tag} again`);
        await sleep(300);
        await escape(app);
        await app.until(`!${CONFIRM}`, 5_000);
        await app.until(`document.activeElement === ${more}`, 3_000).catch(() => assert.fail(`${tag}: Escape gives the focus back to More`));
      }
    } finally {
      await app.close();
    }
  });
}
