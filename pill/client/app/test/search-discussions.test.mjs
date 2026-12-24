// Search tells a project's discussions from its other threads as the sidebar does (`listedThread`), in a real page on a
// real hub: a discussion the member opened is found under Discussions while it rests (its row cut, no `turn_by`) and
// after an agent's message took its last turn; one an agent opened that the member wrote in is found there too, unpinned
// and at rest after an agent's turn (the hub's `joined_at`, G15, held in the cut row); one an agent opened, nobody having
// written in it, and a task in a non-Hive role are found under Threads. With `SEARCH_SHOTS=<folder>`, the box is drawn at the desktop, tablet and
// phone sizes of the UI gate, Dark and Light, for looking at by eye: PNG at twice the pixels, or with
// `SEARCH_SHOTS_FORMAT=webp` (and `SEARCH_SHOTS_DPR`) smaller files, for a build box whose output is all that comes back.
//
// CHROME=… node --test test/search-discussions.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

// The pixel ratio the browser launches at (openApp `scale`), for its pictures too: SEARCH_SHOTS_DPR, else 2.
const SEARCH_SHOTS_DPR = Number(process.env.SEARCH_SHOTS_DPR) || 2;

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args, as) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(as ? ["--as-thread-id", as] : []), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const settle = async (ok, ms = 30_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await sleep(100);
  return ok();
};

const WORD = "Quasar";
const TITLES = {
  idle: `${WORD} integrations plan`,
  woken: `${WORD} board watch follow-up`,
  agent: `${WORD} agent probe`,
  joined: `${WORD} agent pricing review`,
  task: `${WORD} payout task`,
};

/** The threads Search is to tell apart, made on the hub: two the member opened, one an agent opened, one task. */
function seed(hub) {
  const roles = rows(hub, "role");
  const threads = rows(hub, "thread");
  const projects = rows(hub, "project").filter((p) => p.state !== "archived");
  const project = projects.find((p) => {
    const hive = roles.find((r) => r.project_role === "hive" && r.scope?.project === p.id);
    return hive && threads.some((t) => t.project === p.id && t.role === hive.id && t.state !== "archived");
  });
  assert.ok(project, "a project with a Hive discussion");
  const hive = roles.find((r) => r.project_role === "hive" && r.scope?.project === project.id);
  const seat = threads.find((t) => t.project === project.id && t.role === hive.id && t.state !== "archived");
  const task = roles.find((r) => r.scope?.project === project.id && r.project_role && r.project_role !== "hive") ?? roles.find((r) => r.scope?.project === project.id && r.id !== hive.id);
  assert.ok(task, "a project role other than Hive's");
  const made = (key, args, as) => {
    const out = cmd(hub, "thread.create", { project: project.id, title: TITLES[key], ...args }, as);
    const id = madeId(out);
    assert.ok(id, `${key} made: ${J(out)}`);
    return id;
  };
  const ids = {
    idle: made("idle", { harness: "claude-code" }),
    woken: made("woken", { harness: "claude-code" }),
    agent: made("agent", {}, seat.id),
    // An agent's discussion with the project's Hive (named: an agent's thread with no role takes the project's task role).
    joined: made("joined", { role: hive.id }, seat.id),
    task: made("task", { role: task.id }, seat.id),
  };
  return { project, hive, seat, task, ids };
}

/** The names under each category of the open box, and the kind chosen. */
const GROUPS = `(() => {
  const out = {};
  for (const g of document.querySelectorAll('.srw [data-cat]')) out[g.dataset.cat] = [...g.querySelectorAll('[role=option] .rn')].map((n) => n.firstChild?.textContent?.trim() ?? n.textContent.trim());
  return out;
})()`;

async function openSearch(app) {
  await app.run(`document.querySelector('.srw .pal, .srw .srp') || window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await app.until(`!!document.querySelector('.srw input[aria-label=Search]')`, 10_000);
}

async function typeQuery(app, q) {
  await app.run(`(() => { const i = document.querySelector('.srw input[aria-label=Search]'); i.focus(); i.select(); })()`);
  await app.send("Input.insertText", { text: q });
  await app.until(`document.querySelector('.srw input[aria-label=Search]').value === ${J(q)}`, 5_000);
  await sleep(250);
}

const chooseKind = (app, name) => app.run(`[...document.querySelectorAll('.srw .skd-k')].find((b) => b.textContent.trim() === ${J(name)})?.click()`);
const textSwitch = (app) => app.run(`(() => { const t = document.querySelector('.srw .stx input, .srw .stx [role=switch]'); return t ? (t.checked ?? t.getAttribute('aria-checked') === 'true') : null; })()`);

async function chooseProject(app, name) {
  await app.run(`document.querySelector('.srw .spj-b').click()`);
  await app.until(`!!document.querySelector('.srw .spj-l')`, 5_000);
  await app.run(`[...document.querySelectorAll('.srw .spj-o')].find((o) => o.textContent.trim() === ${J(name)})?.click()`);
  await app.until(`document.querySelector('.srw .spj-b')?.getAttribute('aria-label') === ${J(`Project: ${name}`)}`, 5_000);
}

test("Search finds the member's resting and woken discussions under Discussions; an agent's and a task under Threads", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, scale: SEARCH_SHOTS_DPR, signal: t.signal });
  try {
    const s = seed(app.hub);
    // An agent's message takes the woken discussion's last turn (a board watch, a wake, a peer: never the member).
    const sent = cmd(app.hub, "thread.send", { thread: s.ids.woken, text: "The board moved: the integrations wave is ready for review." }, s.seat.id);
    // The task pinned: a pinned task in a role not Hive's is still a thread (the rule the Agent Activity page's
    // `inDiscussions` broke, pinned or written in being enough for it).
    const pinned = cmd(app.hub, "thread.pin", { thread: s.ids.task, on: true });
    assert.notEqual(pinned.ok, false, `the task pinned: ${J(pinned)}`);
    const woke = await settle(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === s.ids.woken);
      return !!t?.last_turn && t.state !== "running" && t.turn_by?.kind && t.turn_by.kind !== "member";
    }, 60_000);
    // The member writes in the agent's discussion (not pinned: only the app pins on a reply), then an agent's message
    // takes its last turn, and it rests: the hub's `joined_at` alone says a person wrote in it.
    const atRest = (id) => settle(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      return !!t && t.state !== "running" && !t.queued?.length;
    }, 60_000);
    await atRest(s.ids.joined);
    const wrote = cmd(app.hub, "thread.send", { thread: s.ids.joined, text: "Keep the free tier." });
    assert.notEqual(wrote.ok, false, `the member wrote in the agent's discussion: ${J(wrote)}`);
    await atRest(s.ids.joined);
    cmd(app.hub, "thread.send", { thread: s.ids.joined, text: "The pricing table is updated." }, s.seat.id);
    const joinedRested = await settle(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === s.ids.joined);
      return !!t && t.state !== "running" && !t.queued?.length && t.turn_by?.kind !== "member";
    }, 60_000);
    const byId = new Map(rows(app.hub, "thread").map((t) => [t.id, t]));
    const said = Object.fromEntries(Object.entries(s.ids).map(([k, id]) => [k, { origin: byId.get(id)?.origin?.kind, role: byId.get(id)?.role === s.hive.id ? "hive" : byId.get(id)?.role ? "other" : null, pinned: byId.get(id)?.pinned ?? false, turn_by: byId.get(id)?.turn_by?.kind ?? null, joined_at: byId.get(id)?.joined_at ?? null, state: byId.get(id)?.state }]));
    console.log(`search-discussions: seeded ${J(said)}; agent's message ${J(sent).slice(0, 200)}`);
    assert.equal(said.idle.origin, "member");
    assert.equal(said.idle.role, "hive", "the resting discussion is Hive's");
    assert.equal(said.woken.role, "hive", "the woken discussion is Hive's");
    assert.equal(said.task.pinned, true, "the task is pinned");
    assert.equal(said.woken.origin, "member");
    assert.equal(said.agent.origin, "thread");
    assert.equal(said.idle.pinned, false);
    assert.equal(said.agent.pinned, false);
    assert.equal(said.task.role, "other");
    assert.ok(woke, `the woken discussion's last turn was not the member's: ${J(said.woken)}`);
    assert.equal(said.joined.origin, "thread", "an agent opened it");
    assert.equal(said.joined.role, "hive", "with the project's Hive");
    assert.equal(said.joined.pinned, false, "unpinned");
    assert.ok(typeof said.joined.joined_at === "number" && said.joined.joined_at > 0, `the hub keeps that the member wrote in it: ${J(said.joined)}`);
    assert.equal(said.agent.joined_at, null, "nobody wrote in the agent's probe");
    assert.ok(joinedRested, `it rests, its last turn an agent's: ${J(said.joined)}`);

    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
    await openSearch(app);
    await typeQuery(app, WORD.toLowerCase());
    assert.equal(await textSwitch(app), false, "Search thread text is off");

    const expectSplit = async (where) => {
      await app.until(`(() => { const g = ${GROUPS}; return (g.discussions?.length ?? 0) >= 3 && (g.threads?.length ?? 0) >= 2; })()`, 15_000).catch(() => null);
      const g = await app.run(GROUPS);
      console.log(`search-discussions: ${where}: ${J(g)}`);
      for (const k of ["idle", "woken", "joined"]) {
        assert.ok(g.discussions?.includes(TITLES[k]), `${where}: ${TITLES[k]} under Discussions (${J(g)})`);
        assert.ok(!g.threads?.includes(TITLES[k]), `${where}: ${TITLES[k]} not under Threads`);
      }
      for (const k of ["agent", "task"]) {
        assert.ok(g.threads?.includes(TITLES[k]), `${where}: ${TITLES[k]} under Threads (${J(g)})`);
        assert.ok(!g.discussions?.includes(TITLES[k]), `${where}: ${TITLES[k]} not under Discussions`);
      }
    };
    await expectSplit("All projects, All");
    // Each kind alone: the box shows that category's head and no other.
    const alone = (cat) => `(() => { const g = ${GROUPS}; const k = Object.keys(g); return k.length === 1 && k[0] === ${J(cat)} && g[${J(cat)}].length >= 2; })()`;
    await chooseKind(app, "Discussions");
    await app.until(alone("discussions"), 10_000);
    const onlyDisc = await app.run(GROUPS);
    assert.deepEqual(Object.keys(onlyDisc), ["discussions"], "the kind alone");
    assert.ok(onlyDisc.discussions.includes(TITLES.idle) && onlyDisc.discussions.includes(TITLES.woken) && onlyDisc.discussions.includes(TITLES.joined), J(onlyDisc));
    assert.ok(!onlyDisc.discussions.includes(TITLES.agent) && !onlyDisc.discussions.includes(TITLES.task), J(onlyDisc));
    await chooseKind(app, "Threads");
    await app.until(alone("threads"), 10_000);
    const onlyThreads = await app.run(GROUPS);
    assert.ok(onlyThreads.threads.includes(TITLES.agent) && onlyThreads.threads.includes(TITLES.task), J(onlyThreads));
    assert.ok(!onlyThreads.threads.includes(TITLES.idle) && !onlyThreads.threads.includes(TITLES.woken) && !onlyThreads.threads.includes(TITLES.joined), J(onlyThreads));
    await chooseKind(app, "All");
    await chooseProject(app, s.project.name);
    await expectSplit(`project ${s.project.name}`);

    // A press on the resting discussion opens it.
    await app.run(`[...document.querySelectorAll('.srw [data-cat=discussions] [role=option]')].find((o) => o.querySelector('.rn')?.firstChild?.textContent?.trim() === ${J(TITLES.idle)})?.click()`);
    await app.until(`!document.querySelector('.srw input[aria-label=Search]') && location.hash.includes(${J(s.ids.idle)})`, 10_000);
    console.log(`search-discussions: opened ${await app.run("location.hash")}`);

    const shots = process.env.SEARCH_SHOTS;
    // The shots go first: the phone's finger, once on, stays for the rest of the page.
    if (shots) await drawShots(app, resolve(shots));
    await phoneInset(app);
  } finally {
    await app.close();
  }
});

/** On a phone, "Search thread text" is a row of its own, its words and its switch kept off the screen's edges. */
async function phoneInset(app) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: SEARCH_SHOTS_DPR, mobile: true });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const base = await app.run(`location.origin + location.pathname`);
  await app.send("Page.navigate", { url: `${base}#/` });
  await sleep(300);
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  await openSearch(app);
  await app.until(`!!document.querySelector('.srw .srp')`, 10_000);
  await typeQuery(app, WORD.toLowerCase());
  const row = await app.until(`(() => {
    const r = document.querySelector('.srw .srp .stx-row');
    const n = r?.querySelector('.u-toggle-n'), s = r?.querySelector('.u-switch');
    if (!n || !s) return null;
    return { words: Math.round(n.getBoundingClientRect().left), sw: Math.round(innerWidth - s.getBoundingClientRect().right), w: innerWidth };
  })()`, 10_000);
  console.log(`search-discussions: phone thread-text row ${J(row)}`);
  assert.equal(row.w, 390);
  assert.ok(row.words >= 8, `the words start ${row.words}px from the left edge`);
  assert.ok(row.sw >= 8, `the switch ends ${row.sw}px from the right edge`);
}

/** The box at the UI gate's sizes, Dark (`ink`) and Light (`paper`): a desktop's mouse first, then a finger. */
async function drawShots(app, out) {
  mkdirSync(out, { recursive: true });
  const base = await app.run(`location.origin + location.pathname`);
  const sizes = [
    ["desktop", 1440, 900, false],
    ["tablet", 834, 1194, true],
    ["phone", 390, 844, true],
  ];
  const made = [];
  const format = process.env.SEARCH_SHOTS_FORMAT === "webp" ? "webp" : "png";
  for (const [name, width, height, finger] of sizes) {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: SEARCH_SHOTS_DPR, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, label] of [["ink", "dark"], ["paper", "light"]]) {
      await app.send("Page.navigate", { url: `${base}?mode=${mode}#/` });
      await sleep(300);
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await sleep(500);
      const pointer = await app.run(`['(pointer: coarse)', '(pointer: fine)'].filter((q) => matchMedia(q).matches).join(' ')`);
      await openSearch(app);
      await typeQuery(app, WORD.toLowerCase());
      await app.until(`(() => { const g = ${GROUPS}; return (g.discussions?.length ?? 0) >= 2; })()`, 15_000);
      // The field let go, so no caret blinks into the picture.
      await app.run(`document.activeElement?.blur?.()`);
      await sleep(400);
      const file = join(out, `search-${name}-${width}x${height}-${label}.${format}`);
      const { data } = await app.send("Page.captureScreenshot", format === "webp" ? { format, quality: 82 } : { format });
      writeFileSync(file, Buffer.from(data, "base64"));
      made.push(`${file} (${pointer})`);
      await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
      await app.until(`!document.querySelector('.srw input[aria-label=Search]')`, 5_000);
    }
  }
  console.log(`search-discussions: shots\n${made.join("\n")}`);
}
