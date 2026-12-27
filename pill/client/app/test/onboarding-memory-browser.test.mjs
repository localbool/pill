// The setup guide's Memory step on a real hub, used as a person uses it: past sessions found on the machines, stood in
// on the page (memory-layer.mjs), imported to the hub with a press. A normal build: nothing of the review's own is in it.
// The same step with a real machine and real session files: onboarding-memory-live.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { cmd, rows, shipped } from "./deliverables-seed.mjs";
import { macRow, standIn } from "./mac-layer.mjs";
import { CLAUDE, CODEX, NODE, OPENCODE, folder, machine, reload, sessionsIn } from "./memory-layer.mjs";

const J = JSON.stringify;
const FLOW = "none,capsules,onboarding_flow";
const STEP = `${FLOW},onboarding_memory_import`;

/** The app on a hub that offers exactly these parts, with nothing added, and these sessions on its machines. */
async function open(t, { features = STEP, found = {}, mac = null, hash = "", ...more } = {}) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  try {
    const app = await openApp({ bare: true, webgl: false, dist: process.env.FLOW_DIST ?? "", ...more, signal: t.signal });
    for (const a of rows(app.hub, "account")) cmd(app.hub, "account.remove", { account: a.name });
    shipped(app.hub);
    if (mac) await standIn(app, mac);
    await sessionsIn(app, found);
    await reload(app, { hash });
    return app;
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const goTo = (app, step) => app.run(`(__pill.onboarding.open(${J(step)}), true)`);
const at = (app, step) => app.until(`document.querySelector('.ofl-main')?.dataset.step === ${J(step)} && !!document.querySelector('.ofl #onb-h')`, 10_000);
/** On the step, and past the moment in which a press is still taken for the last screen's. */
const on = async (app) => (await at(app, "memory"), await wait(700));
const bar = (app) => app.run(`[...document.querySelectorAll('.ofl-st > span:first-of-type')].map((e) => e.textContent.trim())`);
const button = (name) => `[...document.querySelectorAll('.ofl button, .ofl-kv a, .ofl-acts a')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${J(name)})`;
/** Pressed by the keyboard: the focus is on it, and the click has no pointer behind it. */
const press = async (app, name) => {
  await app.until(`!!${button(name)}`, 10_000);
  await app.run(`(${button(name)}.focus(), ${button(name)}.click(), true)`);
};
/** Each row as it is read: its name, its line, and what is at its end. */
const list = (app) => app.run(`[...document.querySelectorAll('.ofl-mem > li')].map((li) => [li.querySelector('.nm').textContent.trim(), li.querySelector('.st2').textContent.trim(), [...li.querySelectorAll('.ok, .ofl-end, button')].map((e) => e.textContent.trim()).join(' | ')])`);
const listed = async (app, want) => {
  await app.until(`JSON.stringify([...document.querySelectorAll('.ofl-mem > li')].map((li) => [li.querySelector('.nm').textContent.trim(), li.querySelector('.st2').textContent.trim(), [...li.querySelectorAll('.ok, .ofl-end, button')].map((e) => e.textContent.trim()).join(' | ')])) === ${J(J(want))}`, 5_000).catch(() => {});
  assert.deepEqual(await list(app), want);
};
const acts = (app) => app.run(`[...document.querySelectorAll('.ofl-acts button')].map((b) => b.textContent.trim())`);
const doing = async (app, want) => {
  await app.until(`JSON.stringify([...document.querySelectorAll('.ofl-acts button')].map((b) => b.textContent.trim())) === ${J(J(want))}`, 5_000).catch(() => {});
  assert.deepEqual(await acts(app), want);
};
const focused = async (app, name) => {
  const is = `(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()`;
  await app.until(`${is} === ${J(name)}`, 5_000).catch(() => {});
  assert.equal(await app.run(`document.activeElement === document.body ? 'the page' : ${is}.slice(0, 80)`), name);
};
const spoken = (app) => app.run(`(window.__said ??= [], window.__saidWatch ??= new MutationObserver(() => document.querySelectorAll('[aria-live]').forEach((e) => { const t = e.textContent.trim(); if (t && window.__said.at(-1) !== t) window.__said.push(t); })).observe(document.body, { subtree: true, childList: true, characterData: true }) ?? true)`);
const sent = (app) => app.run("window.__mem.sent.map(([n, a]) => [n, a.path])");
const sources = (app) => rows(app.hub, "source").map((s) => [s.path, s.name, s.format.harness]).sort();
/** What the capsule says, where nothing draws it but the flat one. */
const capsule = (app, words) => app.until(`[...document.querySelectorAll('.ofl-flat')].some((x) => getComputedStyle(x).opacity !== '0' && x.textContent.trim() === ${J(words)})`, 20_000);
const ready = (app) => app.run(`[...document.querySelectorAll('.ofl-kv > div')].map((d) => [...d.children].map((e) => e.textContent.trim()))`);
const memoryAtReady = async (app) => (await ready(app)).find((r) => r[0] === "Memory") ?? null;

const NOT_THERE = [
  ["a hub that does not offer it", { features: FLOW }],
  ["no sessions anywhere", { found: { machines: [machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", 0) }, { harness: "Codex", installed: true, sessions: null }])] } }],
  ["only on a machine that is offline", { found: { machines: [machine(undefined, { connected: false })] } }],
  ["only of tools Pill cannot import from", { found: { machines: [machine([{ harness: "Devin", sessions: folder("~/.devin", 3) }, { harness: "hermes", usage_only: true, sessions: folder("~/.hermes", 2) }])] } }],
  ["machines that could not be asked", { found: { fails: true } }],
];
for (const [name, how] of NOT_THERE)
  test(`${name}: three steps, no word of past sessions, and the step's own address goes on to Phone`, async (t) => {
    const app = await open(t, how);
    try {
      for (const step of ["harnesses", "devices", "agent", "ready"]) {
        await goTo(app, step);
        await at(app, step);
        await wait(300);
        assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"], step);
        const words = await app.run(`document.querySelector('.onb').textContent`);
        if (step !== "agent" || how.features) assert.doesNotMatch(words, /past sessions|Memory/, step);
      }
      await goTo(app, "harnesses");
      await at(app, "harnesses");
      await goTo(app, "memory");
      await at(app, "devices");
      assert.equal(await app.run("location.hash"), "#/onboarding/devices");
      await app.run("(history.back(), true)");
      await at(app, "harnesses");
    } finally {
      await app.close();
    }
  });

test("Connect, then this step: a row imported, then the rest, said once each, on the capsule and at the hub", async (t) => {
  const app = await open(t, { found: { machines: [machine(undefined, { apps: ["T3 Code", "Orca"] })] }, listen: true });
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await app.until(`document.querySelectorAll('.ofl-st').length === 4`, 10_000);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Memory", "Phone"]);
    await press(app, "Skip for now");
    await at(app, "memory");
    assert.equal(await app.run("document.title"), "Import your past sessions - Set up Pill");
    await focused(app, "Import your past sessions");
    await listed(app, [["Claude Code", "412 sessions", "Import"], ["Codex", "138 sessions", "Import"], ["OpenCode", "9 sessions", "Import"]]);
    await doing(app, ["Import all", "Skip for now"]);
    assert.equal(await app.run(`document.querySelector('.ofl-note').textContent.trim()`), "Includes T3 Code and Orca. New ones are added as you work.");
    await capsule(app, "Pill-E");
    await spoken(app);
    await wait(700);

    await press(app, "Import Codex");
    await listed(app, [["Claude Code", "412 sessions", "Import"], ["Codex", "138 sessions", "Importing"], ["OpenCode", "9 sessions", "Import"]]);
    // The keyboard goes on from the button that went, to the next; the way on is there at once, and the step is ticked.
    await focused(app, "Import OpenCode");
    await doing(app, ["Continue"]);
    await app.until(`!!document.querySelector('.ofl-st[aria-current=step] .onb-ic')`, 5_000);
    await capsule(app, "138 sessions");
    assert.deepEqual(sources(app), [["~/.codex/archived_sessions", "Codex archive", "codex"], ["~/.codex/sessions", "Codex", "codex"]]);
    await app.run(`window.__mem.set({ "~/.codex/sessions": "ready", "~/.codex/archived_sessions": "ready" })`);
    await listed(app, [["Claude Code", "412 sessions", "Import"], ["Codex", "138 sessions", "Imported"], ["OpenCode", "9 sessions", "Import"]]);
    await wait(700);
    await press(app, "Import OpenCode");
    await focused(app, "Import Claude Code");
    await wait(700);
    await press(app, "Import Claude Code");
    await focused(app, "Continue");
    await capsule(app, "559 sessions");
    assert.deepEqual((await app.run("window.__said")).filter((x) => /^Import/.test(x)), ["Importing Codex", "Importing OpenCode", "Importing Claude Code"]);
    await wait(700);
    await press(app, "Continue");
    await at(app, "devices");
    await capsule(app, "Pill-E");
    await goTo(app, "ready");
    await at(app, "ready");
    assert.deepEqual(await ready(app), [["Runs on", "Not yet", "Connect"], ["Memory", "559 sessions"], ["Phone", "Not yet", "Add"]]);
    assert.deepEqual(app.said.filter((x) => x.level === "error" && !/WebGL|favicon|Failed to load resource/.test(x.text)).map((x) => x.text.slice(0, 300)), []);
  } finally {
    await app.close();
  }
});

test("Import all: one press takes them, a second at 0.3s does nothing, the keyboard stays on the button, and the number comes once", async (t) => {
  const app = await open(t, { hash: "#/onboarding/memory" });
  try {
    await at(app, "memory");
    // a second press meant for the last screen's button, where this one now is
    await app.run(`(${button("Import all")}?.click(), true)`);
    await wait(700);
    assert.deepEqual(await sent(app), []);
    await spoken(app);
    await app.run(`(window.__on = new Set(), new MutationObserver(() => document.querySelectorAll('.ofl-flat').forEach((x) => /session/.test(x.textContent) && window.__on.add(x.textContent.trim()))).observe(document.querySelector('.ofl-main'), { subtree: true, childList: true, characterData: true }), window.__mem.wait())`);
    await press(app, "Import all");
    await listed(app, [["Claude Code", "412 sessions", "Importing"], ["Codex", "138 sessions", "Importing"], ["OpenCode", "9 sessions", "Importing"]]);
    // Until it is in Memory the check's place is kept, and nothing is in it: `Importing` is not said to be done.
    const checks = () => app.run(`[...document.querySelectorAll('.ofl-mem .ok')].map((e) => [getComputedStyle(e.querySelector('.onb-ic')).visibility, Math.round(e.getBoundingClientRect().right)])`);
    const before = await checks();
    assert.deepEqual(before.map((x) => x[0]), ["hidden", "hidden", "hidden"]);
    await doing(app, ["Continue"]);
    await focused(app, "Continue");
    await wait(300);
    await app.run(`(document.activeElement.click(), true)`);
    await wait(100);
    assert.equal(await app.run(`document.querySelector('.ofl-main').dataset.step`), "memory", "a double press never skips the screen");
    await app.run("window.__mem.through()");
    await app.until(`document.querySelectorAll('.ofl-mem > li[data-state=reading]').length === 3`, 5_000);
    assert.deepEqual(await checks(), before, "taken, and being read: as it was");
    await capsule(app, "559 sessions");
    await wait(300);
    assert.deepEqual(await app.run("[...window.__on]"), ["559 sessions"], "never a part of it");
    assert.deepEqual((await app.run("window.__said")).filter((x) => /^Import/.test(x)), ["Importing 559 sessions"]);
    assert.equal(sources(app).length, 4);
    await app.run(`window.__mem.set({ "~/.claude/projects": "ready", "~/.codex/sessions": "ready", "~/.codex/archived_sessions": "ready", "~": "ready" })`);
    await listed(app, [["Claude Code", "412 sessions", "Imported"], ["Codex", "138 sessions", "Imported"], ["OpenCode", "9 sessions", "Imported"]]);
    assert.deepEqual(await checks(), before.map((x) => ["visible", x[1]]), "in Memory: the check is there, and the row ends where it did");
    await wait(600);
    await press(app, "Continue");
    await at(app, "devices");
    // Come back to: the number is on it again, and nothing is offered twice.
    await goTo(app, "memory");
    await on(app);
    await capsule(app, "559 sessions");
    await doing(app, ["Continue"]);
    assert.equal((await sent(app)).length, 4);
  } finally {
    await app.close();
  }
});

test("a key held down on a row's button is that row's press alone", async (t) => {
  const app = await open(t, { hash: "#/onboarding/memory" });
  try {
    await on(app);
    await press(app, "Import Claude Code");
    await focused(app, "Import Codex");
    await app.run(`(document.activeElement.click(), true)`);
    await wait(300);
    assert.deepEqual(await sent(app), [["source.add", "~/.claude/projects"]]);
    await wait(500);
    await app.run(`(document.activeElement.click(), true)`);
    await app.until("window.__mem.sent.length === 3", 5_000);
  } finally {
    await app.close();
  }
});

test("one row: its button is the main one; refused, the first words are back and the row says why", async (t) => {
  const app = await open(t, { found: { machines: [machine([CLAUDE])] }, hash: "#/onboarding/memory" });
  try {
    await on(app);
    await listed(app, [["Claude Code", "412 sessions", ""]]);
    await doing(app, ["Import", "Skip for now"]);
    await app.run(`(window.__mem.refuse = ["~/.claude/projects"], true)`);
    await press(app, "Import Claude Code");
    await listed(app, [["Claude Code", "Couldn't import", ""]]);
    assert.equal(await app.run(`document.querySelector('.ofl-mem .onb-fault').getAttribute('role')`), "alert");
    await doing(app, ["Import", "Skip for now"]);
    assert.equal(await app.run(`!!document.querySelector('.ofl-st[aria-current=step] .onb-ic')`), false);
    await capsule(app, "Pill-E");
    await focused(app, "Import Claude Code");
    await wait(700);
    // Not even sent: said as a refusal is, and never left on its way.
    await app.run(`(window.__mem.refuse = [], window.__mem.throws = true)`);
    await press(app, "Import Claude Code");
    await wait(300);
    await listed(app, [["Claude Code", "Couldn't import", ""]]);
    await doing(app, ["Import", "Skip for now"]);
    await wait(700);
    await app.run(`(window.__mem.throws = false, true)`);
    await press(app, "Import Claude Code");
    await listed(app, [["Claude Code", "412 sessions", "Importing"]]);
    await doing(app, ["Continue"]);
    await capsule(app, "412 sessions");
  } finally {
    await app.close();
  }
});

test("part of a row in Memory already, or one of its folders refused: the rest is offered again", async (t) => {
  const app = await open(t, { found: { machines: [machine([CLAUDE, CODEX])] } });
  try {
    // Imported before, with a slash at the folder's end.
    cmd(app.hub, "source.add", { node: NODE.studio, path: "~/.codex/sessions/", name: "Codex", format: { kind: "harness", harness: "codex" } });
    await app.run(`window.__mem.set({ "~/.codex/sessions/": "ready" })`);
    await goTo(app, "memory");
    await on(app);
    await listed(app, [["Claude Code", "412 sessions", "Import"], ["Codex", "26 more sessions", "Import"]]);
    await doing(app, ["Import all", "Skip for now"]);
    await app.run(`(window.__mem.refuse = ["~/.codex/archived_sessions"], true)`);
    await press(app, "Import Codex");
    await listed(app, [["Claude Code", "412 sessions", "Import"], ["Codex", "Couldn't import", "Import"]]);
    assert.deepEqual(await sent(app), [["source.add", "~/.codex/archived_sessions"]], "never the one there already");
    await app.run(`(window.__mem.refuse = [], true)`);
    await wait(700);
    await press(app, "Import all");
    await listed(app, [["Claude Code", "412 sessions", "Importing"], ["Codex", "138 sessions", "Importing"]]);
    await capsule(app, "550 sessions");
  } finally {
    await app.close();
  }
});

test("another device was first: taken all the same, never a fault", async (t) => {
  const app = await open(t, { found: { machines: [machine([CLAUDE])] }, hash: "#/onboarding/memory" });
  try {
    await on(app);
    await app.run("window.__mem.wait()");
    await press(app, "Import Claude Code");
    cmd(app.hub, "source.add", { node: NODE.studio, path: "~/.claude/projects", name: "Claude Code", format: { kind: "harness", harness: "claude-code" } });
    await app.run("window.__mem.through()");
    await listed(app, [["Claude Code", "412 sessions", "Importing"]]);
    await wait(300);
    assert.equal(await app.run(`!!document.querySelector('.ofl-mem .onb-fault')`), false);
    assert.equal(sources(app).length, 1);
  } finally {
    await app.close();
  }
});

test("could not be read: Try again reads it again; its machine gone offline: it says so and goes on by itself", async (t) => {
  const app = await open(t, { found: { machines: [machine([CLAUDE, OPENCODE])] }, hash: "#/onboarding/memory" });
  try {
    await on(app);
    await press(app, "Import all");
    await app.until("window.__mem.sent.length === 2", 5_000);
    await app.run(`window.__mem.set({ "~/.claude/projects": "failed", "~": "offline" })`);
    await listed(app, [["Claude Code", "Couldn't be read", "Try again"], ["OpenCode", "9 sessions", "Offline"]]);
    await doing(app, ["Continue"]);
    await press(app, "Try again, Claude Code");
    await listed(app, [["Claude Code", "412 sessions", "Importing"], ["OpenCode", "9 sessions", "Offline"]]);
    assert.deepEqual((await sent(app)).at(-1), ["source.rescan", "~/.claude/projects"]);
    await focused(app, "Continue");
    await app.run(`window.__mem.set({ "~/.claude/projects": "ready", "~": "ready" })`);
    await listed(app, [["Claude Code", "412 sessions", "Imported"], ["OpenCode", "9 sessions", "Imported"]]);
  } finally {
    await app.close();
  }
});

test("the machines say what they have only after Connect was left: the step does not come in behind the person, and Ready offers it", async (t) => {
  const app = await open(t, { found: { answers: false } });
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await wait(300);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
    await press(app, "Skip for now");
    await at(app, "devices");
    await app.run("window.__mem.answer()");
    await wait(500);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
    await goTo(app, "ready");
    await at(app, "ready");
    assert.deepEqual(await memoryAtReady(app), ["Memory", "Not yet", "Import"]);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
    await press(app, "Import past sessions");
    await on(app);
    assert.deepEqual(await bar(app), ["Name", "Connect", "Memory", "Phone"], "now it was asked for");
    await press(app, "Import OpenCode");
    await wait(700);
    await goTo(app, "ready");
    await at(app, "ready");
    assert.deepEqual(await memoryAtReady(app), ["Memory", "9 sessions", "Import more"]);
    assert.equal((await bar(app)).length, 4, "and it stays");
  } finally {
    await app.close();
  }
});

for (const [route, go] of [
  ["Welcome, an agent, Ready", async (app) => {
    await goTo(app, "welcome");
    await at(app, "welcome");
    await press(app, "Have an agent do it");
    await at(app, "agent");
    await press(app, "Continue");
    await at(app, "ready");
  }],
  ["Name, then Phone in the bar", async (app) => {
    await goTo(app, "assistant");
    await at(app, "assistant");
    await app.run(`([...document.querySelectorAll('.ofl-st')].find((a) => /Phone/.test(a.textContent)).click(), true)`);
    await at(app, "devices");
  }],
])
  test(`past the step by ${route}, before the machines have said: it does not come in under the person`, async (t) => {
    const app = await open(t, { found: { answers: false } });
    try {
      await go(app);
      await app.run("window.__mem.answer()");
      await wait(600);
      assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
      assert.equal(await app.run(`/Memory/.test(document.querySelector('.ofl-kv')?.textContent ?? '')`), false);
      // The next time at Ready it is offered, and asked for it is there.
      await goTo(app, "devices");
      await at(app, "devices");
      await goTo(app, "ready");
      await at(app, "ready");
      assert.deepEqual(await memoryAtReady(app), ["Memory", "Not yet", "Import"]);
      assert.deepEqual(await bar(app), ["Name", "Connect", "Phone"]);
      await press(app, "Import past sessions");
      await at(app, "memory");
      assert.equal((await bar(app)).length, 4);
    } finally {
      await app.close();
    }
  });

test("Connect's Skip for now pressed twice: this step stays, its own Skip a moment later goes on", async (t) => {
  const app = await open(t);
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await app.until(`document.querySelectorAll('.ofl-st').length === 4`, 10_000);
    const after = await app.run(`(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      const skip = () => [...document.querySelectorAll('.ofl-acts button')].find((b) => b.textContent.trim() === 'Skip for now');
      const since = performance.now();
      skip().click();
      while (!document.querySelector('.ofl-mem') || !skip()) await frame();
      const took = performance.now() - since;
      skip().click();
      for (let i = 0; i < 10; i++) await frame();
      return [document.querySelector('.ofl-main').dataset.step, took < 600];
    })()`);
    assert.deepEqual(after, ["memory", true]);
    await wait(700);
    await press(app, "Skip for now");
    await at(app, "devices");
    assert.deepEqual(await sent(app), []);
  } finally {
    await app.close();
  }
});

test("which machine is this computer said last: the rows wait for it, and its own are first", async (t) => {
  const machines = [machine([CODEX], { node: NODE.mini, name: "Attic" }), machine([CLAUDE])];
  const app = await open(t, { found: { machines, local: NODE.studio, late: true }, hash: "#/onboarding/memory" });
  try {
    await app.until(`!!document.querySelector('.ofl-main')`, 10_000);
    await wait(500);
    assert.equal(await app.run(`!!document.querySelector('.ofl-mem')`), false);
    await app.run("window.__mem.arrive()");
    await at(app, "memory");
    await listed(app, [["Claude Code", "Studio · 412 sessions", "Import"], ["Codex", "Attic · 138 sessions", "Import"]]);
  } finally {
    await app.close();
  }
});

test("said only once Ready is on screen: no row comes in under the person; the next time there is one", async (t) => {
  const app = await open(t, { found: { answers: false } });
  try {
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await press(app, "Skip for now");
    await at(app, "devices");
    await goTo(app, "ready");
    await at(app, "ready");
    await app.run("window.__mem.answer()");
    await wait(500);
    assert.equal(await memoryAtReady(app), null);
    await goTo(app, "devices");
    await at(app, "devices");
    await goTo(app, "ready");
    await at(app, "ready");
    assert.deepEqual(await memoryAtReady(app), ["Memory", "Not yet", "Import"]);
  } finally {
    await app.close();
  }
});

test("its address, opened before the machines have said: it waits a moment, then goes on; said in time, it is there", async (t) => {
  const app = await open(t, { found: { answers: false }, hash: "#/onboarding/memory" });
  try {
    await app.until(`!!document.querySelector('.ofl-main')`, 10_000);
    assert.equal(await app.run(`document.querySelector('.ofl-main').dataset.step`), "memory");
    assert.equal(await app.run(`!!document.querySelector('.ofl #onb-h')`), false, "nothing is said of it meanwhile");
    await at(app, "devices");
    await app.run(`(__pill.onboarding.close(), true)`);
    await app.until(`!document.querySelector('.onb')`, 5_000);
    await goTo(app, "memory");
    await wait(300);
    await app.run("window.__mem.answer()");
    await at(app, "memory");
  } finally {
    await app.close();
  }
});

test("listed, it stays with its rows as they were, whatever comes; and Later or Back in the middle leaves the import under way", async (t) => {
  const app = await open(t, { hash: "#/onboarding/memory" });
  try {
    await on(app);
    await app.run("window.__mem.wait()");
    await press(app, "Import all");
    await app.until("window.__mem.sent.length === 4", 5_000);
    // Back, before anything was answered
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await capsule(app, "Pill-E");
    await goTo(app, "memory");
    await at(app, "memory");
    await listed(app, [["Claude Code", "412 sessions", "Importing"], ["Codex", "138 sessions", "Importing"], ["OpenCode", "9 sessions", "Importing"]]);
    await press(app, "Later");
    await app.until(`!document.querySelector('.onb')`, 5_000);
    await app.run("window.__mem.through()");
    for (let i = 0; i < 50 && sources(app).length < 4; i++) await wait(100);
    assert.equal(sources(app).length, 4);
    await goTo(app, "memory");
    await at(app, "memory");
    await doing(app, ["Continue"]);
    assert.equal((await sent(app)).length, 4);
  } finally {
    await app.close();
  }
});

test("two machines, and homes of their own: each row says whose it is, and so does its button", async (t) => {
  const work = { ...CLAUDE, sessions_extra: [folder("~/.claude-work/projects", 57, { via: "~/.claude-work" })] };
  const orca = { ...CODEX, sessions_extra: [folder("~/.config/orca/x/sessions", 38, { via: "Orca" })] };
  const app = await open(t, { found: { machines: [machine([orca], { node: NODE.mini, name: "Attic" }), machine([work])] }, hash: "#/onboarding/memory" });
  try {
    await on(app);
    await listed(app, [
      ["Codex", "Attic · 112 sessions", "Import"],
      ["Codex", "Attic · Orca · 38 sessions", "Import"],
      ["Claude Code", "Studio · 412 sessions", "Import"],
      ["Claude Code", "Studio · ~/.claude-work · 57 sessions", "Import"],
    ]);
    await press(app, "Import Codex, Orca, Attic");
    await focused(app, "Import Claude Code, Studio");
    await app.until("window.__mem.sent.length === 1", 5_000);
    assert.equal(await app.run("window.__mem.sent[0][1].name"), "Codex (Orca) on Attic");
  } finally {
    await app.close();
  }
});

test("the agent's prompt has the step where it is offered, and the older guide has it at its Devices", async (t) => {
  const app = await open(t);
  try {
    await goTo(app, "agent");
    await at(app, "agent");
    const prompt = await app.run(`document.querySelector('.ofl-prompt pre').textContent`);
    assert.match(prompt, /^4\. Optional: my past sessions\./m);
    assert.match(prompt, /^5\. Ask me/m);
    assert.equal(await app.run(`document.querySelectorAll('.ofl-ck > li').length`), 4, "its four checks are as they were");
  } finally {
    await app.close();
  }
  const older = await open(t, { features: "none,capsules,onboarding_memory_import" });
  try {
    await goTo(older, "agent");
    await older.until(`!!document.querySelector('.onb pre')`, 10_000);
    assert.doesNotMatch(await older.run(`document.querySelector('.onb').textContent`), /past sessions/);
    await goTo(older, "memory");
    await older.until(`document.querySelector('.onb .onb-stage')?.dataset.step === 'devices'`, 10_000);
    assert.equal(await older.run(`!!document.querySelector('.ofl')`), false);
  } finally {
    await older.close();
  }
});

const LABELS = { 3: ["Name", "Connect", "Phone"], 4: ["Name", "Connect", "Memory", "Phone"], 5: ["Name", "Connect", "Memory", "Permissions", "Phone"] };
for (const n of [3, 4, 5])
  test(`the bar with ${n} steps, all ticked: whole at every width, and the current one with its count where they do not fit`, async (t) => {
    const none = { machines: [machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", 0) }])] };
    const app = await open(t, { features: `${STEP},onboarding_permissions`, found: n === 3 ? none : {}, mac: n === 5 ? { row: macRow() } : null });
    try {
      await goTo(app, "harnesses");
      await at(app, "harnesses");
      await app.until(`document.querySelectorAll('.ofl-st').length === ${n}`, 10_000);
      for (const width of [1440, 1000, 999, 834, 700, 699, 390, 360]) {
        await app.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 0, mobile: false });
        for (const [i, step] of LABELS[n].entries()) {
          await goTo(app, { Name: "assistant", Connect: "harnesses", Memory: "memory", Permissions: "permissions", Phone: "devices" }[step]);
          await app.until(`document.querySelector('.ofl-st[aria-current=step] > span')?.textContent.trim() === ${J(step)}`, 5_000);
          await wait(150);
          const seen = await app.run(`(() => {
            const steps = [...document.querySelectorAll('.ofl-st')];
            for (const e of steps) if (!e.querySelector('.onb-ic')) { const t = document.createElement('span'); t.className = 'x-tick'; t.style.cssText = 'flex:none;width:14px;height:14px'; e.prepend(t); }
            const all = [...document.querySelectorAll('.ofl-bar > button, .ofl-st')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
            const nav = document.querySelector('.ofl-steps');
            const back = document.querySelector('.ofl-bar > .ofl-ib')?.getBoundingClientRect();
            const out = {
              over: all.some((r, i) => i && r.left < all[i - 1].right - .5),
              out: nav.scrollWidth > nav.clientWidth + 1,
              side: all.at(-1).right <= innerWidth + .5,
              whole: innerWidth >= 1000 || Math.abs(back.width - back.height) < .5,
              steps: steps.filter((e) => e.getClientRects().length).map((e) => [...e.querySelectorAll('span:not(.x-tick):not(.onb-vh)')].filter((x) => x.getClientRects().length).map((x) => x.textContent.trim()).join(' ')),
            };
            document.querySelectorAll('.x-tick').forEach((e) => e.remove());
            return out;
          })()`);
          const counts = (n === 5 && width < 1000) || (n > 3 && width < 700);
          assert.deepEqual(seen, { over: false, out: false, side: true, whole: true, steps: counts ? [`${step} ${i + 1} of ${n}`] : LABELS[n] }, `${width}, ${step}`);
        }
      }
    } finally {
      await app.close();
    }
  });

/** The flat capsule that is seen, as it is laid out and not as it leans: its words' boxes and size, and where its cap begins. */
const flat = (app) =>
  app.run(`(() => {
    const e = [...document.querySelectorAll('.ofl-flat')].find((x) => getComputedStyle(x).opacity !== '0' && x.textContent.trim()), on = e.querySelector('span');
    const box = (x) => x && { says: x.textContent, left: x.offsetLeft, right: x.offsetLeft + x.offsetWidth, top: x.offsetTop, bottom: x.offsetTop + x.offsetHeight, size: parseFloat(getComputedStyle(x).fontSize), digits: getComputedStyle(x).fontVariantNumeric, y: x.getBoundingClientRect().top };
    return { says: e.textContent, w: e.offsetWidth, h: e.offsetHeight, cut: on.scrollWidth > on.clientWidth || on.scrollHeight > on.clientHeight, number: box(on.querySelector('b')), counts: box(on.querySelector('small')), dir: getComputedStyle(on).direction, starts: parseFloat(getComputedStyle(on).paddingLeft) };
  })()`);
for (const [sessions, number] of [[550, "559"], [12_345_669, "12,345,678"]])
  test(`with nothing to draw it with, ${number} is on the flat capsule over what it counts, clear of its cap, whichever way the page reads`, async (t) => {
    const app = await open(t, { hash: "#/onboarding/memory", found: { machines: [machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", sessions) }, OPENCODE])] } });
    try {
      await on(app);
      const name = await flat(app);
      await press(app, "Import all");
      await capsule(app, `${number} sessions`);
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const dir of ["ltr", "rtl"]) {
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
        await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
        await wait(1000);
        const { says, w, h, cut, number: n, counts: c } = await flat(app);
        const where = `${width}, ${dir}: ${J({ w, h, n, c })}`;
        assert.deepEqual([says, n.says, c.says, cut, n.digits], [`${number} sessions`, number, "sessions", false, "normal"], where);
        assert.ok(n.size > c.size * 1.4 && n.bottom <= c.top + 1 && n.y < c.y, `the number large, and over the word; ${where}`);
        for (const x of [n, c]) assert.ok(x.left >= w * 0.04 && x.right <= w * 0.48, `on the white, clear of its end and of the cap; ${where}`);
        assert.ok(Math.abs(n.left + n.right - c.left - c.right) <= 3 && Math.abs(n.top + c.bottom - h) <= 3, `one in the middle of the other, both in the middle of its height; ${where}`);
      }
      // A name is on one line as ever, from the same place, right to left too.
      await goTo(app, "harnesses");
      await capsule(app, "Pill-E");
      await wait(1000);
      const back = await flat(app);
      assert.deepEqual([back.says, back.number, back.dir], [name.says, null, "ltr"]);
      assert.ok(Math.abs(back.starts / back.w - 0.16) < 0.005 && Math.abs(name.starts / name.w - 0.16) < 0.005, J([name, back]));
    } finally {
      await app.close();
    }
  });

/** Everything on the step inside its window, no fact of a line broken or lying over another, and the way on on screen. */
const whole = (app) =>
  app.run(`(() => {
    const past = [...document.querySelectorAll('.ofl-pane *, .ofl-bar *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && !e.closest('.onb-vh, svg') && (r.left < -1 || r.right > innerWidth + 1); }).map((e) => e.className || e.tagName);
    const on = document.querySelector('.ofl-acts .onb-btn').getBoundingClientRect();
    return { past: past.slice(0, 5), on: on.top >= 0 && on.bottom <= innerHeight + 1, broken: [...document.querySelectorAll('.ofl-fact')].filter((e) => e.getBoundingClientRect().height > 20).length, rows: [...new Set([...document.querySelectorAll('.ofl-mem > li')].filter((li) => li.querySelector('.st2').getBoundingClientRect().height < 20).map((li) => li.getBoundingClientRect().height))] };
  })()`);
const LONG = "~/.claude-the-second-account-of-mine";
const EVERY = [
  { ...CLAUDE, sessions_extra: [folder(`${LONG}/projects`, 57, { via: LONG })] },
  { ...CODEX, sessions_extra: [...CODEX.sessions_extra, folder("~/.config/orca/x/sessions", 38, { via: "Orca" })] },
  { harness: "Antigravity", sessions: folder("~/.gemini/antigravity-cli/conversations", 64) },
  OPENCODE,
];
for (const [width, height, finger] of [[1440, 900, false], [1280, 720, false], [834, 1194, true], [390, 844, true], [390, 600, true], [360, 640, true]])
  test(`a window of ${width} by ${height}${finger ? ", with a finger" : ""}: six rows and a long folder, left to right and right to left, before and after a press`, async (t) => {
    const machines = [machine(EVERY), machine([CLAUDE], { node: NODE.mini, name: "The computer in the attic upstairs" })];
    const app = await open(t, { width, height, found: { machines } });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      if (finger) await app.send("Emulation.setEmulatedMedia", { features: [["hover", "none"], ["pointer", "coarse"], ["any-hover", "none"], ["any-pointer", "coarse"]].map(([name, value]) => ({ name, value })) });
      for (const dir of ["ltr", "rtl"]) {
        await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
        await goTo(app, "harnesses");
        await at(app, "harnesses");
        await goTo(app, "memory");
        await on(app);
        await wait(500);
        const seen = await whole(app);
        assert.deepEqual(seen, { past: [], on: true, broken: 0, rows: seen.rows.length ? [64] : [] }, dir);
        if (finger) assert.deepEqual(await app.run(`[...document.querySelectorAll('.ofl-mem button, .ofl-acts button')].filter((b) => b.getBoundingClientRect().height < 44).length`), 0);
      }
      // the line reads on from its own side: the first fact is the furthest right
      const facts = await app.run(`[...document.querySelectorAll('.ofl-mem > li')].map((li) => [...li.querySelectorAll('.ofl-fact')].map((e) => e.getBoundingClientRect())).find((f) => f.length > 1 && Math.abs(f[0].top - f[1].top) < 2)?.map((r) => r.left) ?? null`);
      if (facts) assert.ok(facts[0] > facts[1], J(facts));
      // The last row is reached, clear of the button at the foot.
      await app.run(`(document.querySelector('.ofl-mem > li:last-child button').scrollIntoView({ block: 'nearest' }), true)`);
      await wait(200);
      assert.equal(await app.run(`(() => { const b = document.querySelector('.ofl-mem > li:last-child button'); const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`), true);
      const heights = () => app.run(`[...document.querySelectorAll('.ofl-mem > li')].map((li) => li.getBoundingClientRect().height)`);
      const were = await heights();
      await press(app, "Import all");
      await app.until(`document.querySelectorAll('.ofl-mem .ok').length === 7`, 5_000);
      await wait(200);
      assert.deepEqual((await whole(app)).past, []);
      assert.deepEqual(await heights(), were, "no row grows or shrinks as it is pressed");
    } finally {
      await app.close();
    }
  });

/** The keyboard, by Tab, onto this control; what it is drawn with there, and what it was. */
const tabTo = async (app, name) => {
  const look = `(() => { const c = getComputedStyle(${button(name)} ?? document.querySelector(${J(name)})); return [c.backgroundColor, c.boxShadow, c.outlineStyle]; })()`;
  await app.run(`(document.activeElement?.blur(), document.querySelector('#onb-h').focus(), true)`);
  const was = await app.run(look);
  for (let i = 0; i < 30; i++) {
    for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    if (await app.run(`document.activeElement === (${button(name)} ?? document.querySelector(${J(name)}))`)) {
      await wait(250);
      return { was, now: await app.run(look) };
    }
  }
  assert.fail(`Tab never came to ${name}`);
};
test("the keyboard on a button of the guide is seen: a step in tone, never a ring; in High Contrast the app's own ring, and nothing else", async (t) => {
  const app = await open(t, { hash: "#/onboarding/memory" });
  try {
    await on(app);
    for (const name of ["Import Codex", "Import all", "Skip for now", "Later", "Pill setup, back to the start", "Switch to light theme"]) {
      const { was, now } = await tabTo(app, name);
      assert.notEqual(now[0], was[0], name);
      assert.deepEqual([now[1], now[2]], ["none", "none"], `${name}: no ring`);
    }
    // In both themes the button the keyboard is on stands out from its row more than one it is not on. That goes by the
    // app's own tones: were a control paler than its row, a step down would bring it to the row's. On Ready too, which
    // every guide has.
    for (const [step, name, other] of [["memory", "Import Codex", "Import Claude Code"], ["ready", "Import past sessions", "Add a phone"]])
      for (const mode of ["paper", "ink"]) {
        await goTo(app, step);
        await at(app, step);
        if ((await app.run(`document.querySelector('.scr').dataset.mode`)) !== mode) await press(app, `Switch to ${mode === "paper" ? "light" : "dark"} theme`);
        await app.until(`document.querySelector('.scr').dataset.mode === ${J(mode)}`, 5_000);
        await wait(700);
        await tabTo(app, name);
        const [on_, off] = await app.run(`(() => {
          const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const lum = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => (x /= 255) <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0); };
          return [${button(name)}, ${button(other)}].map((b) => { const [x, y] = [b, b.closest('.onb-hr, .ofl-kv > div')].map((e) => lum(getComputedStyle(e).backgroundColor)).sort((p, q) => q - p); return (x + .05) / (y + .05); });
        })()`);
        assert.ok(on_ >= 1.25 && on_ > off, `${name}, ${mode}: ${on_.toFixed(2)} on its row, ${off.toFixed(2)} without the keyboard`);
      }
    // Connect's Continue, with nothing to go on with yet: its quiet words are read with the keyboard on it too
    await goTo(app, "harnesses");
    await at(app, "harnesses");
    await wait(900);
    const { now } = await tabTo(app, "Continue");
    const read = await app.run(`(() => {
      const b = ${button("Continue")}, c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const lum = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => (x /= 255) <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0); };
      const [x, y] = [lum(getComputedStyle(b).color), lum(getComputedStyle(b).backgroundColor)].sort((p, q) => q - p);
      return [b.getAttribute('aria-disabled'), (x + .05) / (y + .05)];
    })()`);
    assert.equal(read[0], "true");
    assert.ok(read[1] >= 4.5, `Continue, waiting, with the keyboard on it: ${read[1].toFixed(2)} on ${now[0]}`);
    await goTo(app, "memory");
    await on(app);
    // On the narrowest phones the logo's ground, wider than its words, is still whole on the first screen.
    for (const width of [379, 360]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height: 700, deviceScaleFactor: 0, mobile: false });
      await goTo(app, "welcome");
      await at(app, "welcome");
      await wait(400);
      const { now, was } = await tabTo(app, "Pill setup, back to the start");
      assert.notEqual(now[0], was[0]);
      const logo = await app.run(`(() => { const r = ${button("Pill setup, back to the start")}.getBoundingClientRect(); return [r.left, r.right]; })()`);
      assert.ok(logo[0] >= 0 && logo[1] <= width, `${width}: ${J(logo)}`);
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await goTo(app, "memory");
    await on(app);
    // by a pointer it is as it was
    await app.run(`(delete document.documentElement.dataset.kbd, ${button("Import Codex")}.focus(), true)`);
    const rest = await app.run(`getComputedStyle(${button("Import Claude Code")}).backgroundColor`);
    assert.equal(await app.run(`getComputedStyle(${button("Import Codex")}).backgroundColor`), rest);
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: "dark" }] });
    for (const name of ["Import Codex", "Import all", "Skip for now", "Later", "Pill setup, back to the start"]) {
      const { was, now } = await tabTo(app, name);
      assert.deepEqual([now[0], now[1], was[2], now[2]], [was[0], was[1], "none", "solid"], `${name}, in High Contrast`);
      // the page's own ink, whole on the page: Highlight says a thing is chosen, not where the keyboard is
      const ring = await app.run(`(() => { const e = document.activeElement, c = getComputedStyle(e), r = e.getBoundingClientRect(), out = parseFloat(c.outlineWidth) + parseFloat(c.outlineOffset); const probe = document.body.appendChild(document.createElement('i')); probe.style.cssText = 'forced-color-adjust:none;color:CanvasText'; const ink = getComputedStyle(probe).color; probe.remove(); return [c.outlineColor === ink, r.left - out >= 0 && r.top - out >= 0 && r.right + out <= innerWidth && r.bottom + out <= innerHeight]; })()`);
      assert.deepEqual(ring, [true, true], name);
    }
  } finally {
    await app.close();
  }
});

test("High Contrast on both grounds: every word, the check and a fault are seen, and each row has an edge", async (t) => {
  const app = await open(t, { hash: "#/onboarding/memory" });
  try {
    await on(app);
    await app.run(`(window.__mem.refuse = ["~"], true)`);
    await press(app, "Import all");
    await app.until("window.__mem.sent.length === 4", 5_000);
    await app.run(`window.__mem.set({ "~/.claude/projects": "failed", "~/.codex/sessions": "ready", "~/.codex/archived_sessions": "ready" })`);
    await listed(app, [["Claude Code", "Couldn't be read", "Try again"], ["Codex", "138 sessions", "Imported"], ["OpenCode", "Couldn't import", "Import"]]);
    for (const ground of ["dark", "light"])
      for (const mode of ["ink", "paper"]) {
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: ground }] });
        if ((await app.run(`document.querySelector('.scr').dataset.mode`)) !== mode) await press(app, `Switch to ${mode === "paper" ? "light" : "dark"} theme`);
        await app.until(`document.querySelector('.scr').dataset.mode === ${J(mode)}`, 5_000);
        await wait(400);
        const seen = await app.run(`(() => {
          const probe = document.body.appendChild(document.createElement('i')); probe.style.cssText = 'forced-color-adjust:none;color:Canvas';
          const parts = (c) => (c.match(/[\\d.]+/g) ?? []).map(Number);
          const canvas = parts(getComputedStyle(probe).color); probe.remove();
          const lum = ([r, g, b]) => [r, g, b].map((x) => (x /= 255) <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((n, x, i) => n + x * [.2126, .7152, .0722][i], 0);
          const under = (e) => { if (!e) return canvas; const [r, g, b, a = 1] = parts(getComputedStyle(e).backgroundColor); const below = a < 1 ? under(e.parentElement) : canvas; return [r, g, b].map((x, i) => x * a + below[i] * (1 - a)); };
          const faint = [];
          for (const e of document.querySelectorAll('.ofl-pane *')) {
            const said = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || e.matches('svg.pg, .onb-ic');
            if (!said || e.getBoundingClientRect().width < 2 || e.closest('.onb-vh')) continue;
            const [a, b] = [lum(parts(getComputedStyle(e).color)), lum(under(e))].sort((x, y) => y - x);
            if ((a + .05) / (b + .05) < 4.5) faint.push([e.className?.baseVal ?? e.className, e.textContent.trim().slice(0, 20), getComputedStyle(e).color]);
          }
          return { faint, edges: [...document.querySelectorAll('.ofl-mem > li')].map((e) => getComputedStyle(e).borderTopWidth) };
        })()`);
        assert.deepEqual(seen, { faint: [], edges: ["1px", "1px", "1px"] }, `${mode}, on ${ground}`);
      }
  } finally {
    await app.close();
  }
});
