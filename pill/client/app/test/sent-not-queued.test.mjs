// A message sent while no turn runs (a brand-new thread or discussion, a stopped one: warm, asleep or settled) is drawn as sent
// at once, in the transcript, and never listed in the Queued strip on its way to the turn that takes it; one sent with
// an inline chip too. Until that turn starts the head never reads "Idle" over it (#56789). Watched every frame and on
// every change, against a real hub and the stand-in node.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);

async function eventually(f, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(150);
  }
}

async function typeAndSend(app, text) {
  for (const ch of text) await app.send("Input.insertText", { text: ch });
  const base = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: "\r", unmodifiedText: "\r" });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/**
 * Watches the page for `words`: every frame and every change, whether the Queued strip lists them, how many of the
 * thread's sent messages hold them, and how often the thread ran while the message its turn took was still in its queue
 * (the hand-off this test is about: none seen, and it proved nothing), and from when to when it was seen (a span of
 * a frame or two: the slow hand-off never happened, only the beat between two writes). `words`: what the thread's head
 * says while its row rests with the message at the head of its queue, before any turn has it, two frames running (the
 * row may be a frame ahead of the page). What it saw is read back with `seen()`.
 */
async function watch(app, words) {
  await app.run(`(() => {
    const words = ${J(words)};
    const w = { queued: [], most: 0, frames: 0, mes: 0, handoff: 0, first: null, last: null, stop: false, words: [], rested: false };
    window.__watch = w;
    const look = (why) => {
      const qs = [...document.querySelectorAll('.qs .qt')].some((e) => e.textContent.includes(words));
      const mes = [...document.querySelectorAll('.th article.me')].filter((e) => e.textContent.includes(words)).length;
      w.mes = mes;
      w.most = Math.max(w.most, mes + (qs ? 1 : 0));
      const id = (location.hash.match(/thr_[0-9A-Z]+/) ?? [])[0];
      const row = id ? __pill.the().row('thread', id) : null;
      // What the running turn takes, or may be taking while the hub has not said (\`turnTakes\` in pending.ts).
      const taking = row?.state === 'running' ? row.turn_message || (row.turn_unsaid ? row.queued?.[0]?.id : null) || null : null;
      if (taking && (row.queued ?? []).some((q) => q.id === taking)) {
        w.handoff++;
        w.last = performance.now();
        w.first ??= w.last;
      }
      if (why === 'frame') {
        const rests = (row?.state === 'asleep' || row?.state === 'warm') && !!row.queued?.[0]?.text?.includes(words) && w.handoff === 0;
        const word = document.querySelector('.th .th-word')?.textContent.trim();
        if (rests && w.rested && word && !w.words.includes(word)) w.words.push(word);
        w.rested = rests;
      }
      if (qs && w.queued.length < 20) {
        w.queued.push({ why, t: Math.round(performance.now()), state: row?.state ?? null, queue: (row?.queued ?? []).map((q) => ({ id: q.id, local: q.local === true, cmd: q.cmd ?? null })), mes });
      }
    };
    w.observer = new MutationObserver(() => look('change'));
    w.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const frame = () => { if (w.stop) return; w.frames++; look('frame'); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    return true;
  })()`);
  return {
    seen: () => app.run(`(() => { const w = window.__watch; return { queued: w.queued, most: w.most, frames: w.frames, mes: w.mes, words: w.words, handoff: w.handoff, span: w.first === null ? 0 : Math.round(w.last - w.first) }; })()`),
    stop: () => app.run(`(() => { const w = window.__watch; w.stop = true; w.observer.disconnect(); return true; })()`),
  };
}

/** Sends `words` from the composer on screen and checks they were drawn as sent at once, never as queued, until the turn ends. */
async function sendsAsSent(app, what, words, opts = {}) {
  const w = await watch(app, words);
  await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); return true; })()`);
  if (opts.chip) {
    await app.run(`(() => { const t = document.querySelector('#msg'); const d = new DataTransfer(); d.setData('text/plain', ${J(opts.chip)}); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`document.querySelectorAll('#msg .ich[data-token-type=ref]').length === 1`, 10_000);
    await app.send("Input.insertText", { text: " " });
  }
  await typeAndSend(app, words);
  const id = await app.until(`(location.hash.match(/thr_[0-9A-Z]+/) ?? [])[0]`, 15_000);
  // Drawn as sent within a moment of Send, a chip's message too: through the hand-off it is drawn as the turn's, not
  // only once its copy comes.
  await app.until(`window.__watch.mes >= 1`, 3_000).catch(async (e) => {
    throw new Error(`${what}: never drawn as sent: ${e.message} ${J(await w.seen())}`);
  });
  // Through the hop to the hub's queue, the turn's start and its end.
  await eventually(() => {
    const r = rows(app.hub, "thread").find((x) => x.id === id);
    return r && r.state !== "running" && r.state !== "queued" && !(r.queued ?? []).length;
  }, `${what}: its turn over`, 60_000).catch(async (e) => {
    const r = rows(app.hub, "thread").find((x) => x.id === id);
    throw new Error(`${e.message}: ${J({ state: r?.state, queued: r?.queued, model: r?.model, harness: r?.harness, place: r?.place })} seen ${J(await w.seen())}`);
  });
  await sleep(1_500);
  const seen = await w.seen();
  await w.stop();
  console.log(`${what}: ${J({ frames: seen.frames, handoff: seen.handoff, span: seen.span, most: seen.most, mes: seen.mes, words: seen.words, queued: seen.queued.length })}`);
  assert.ok(seen.handoff > 0, `${what}: the turn ran while its message was still queued (the hand-off was seen): ${J(seen)}`);
  // The node takes the turn 4 s after it starts (PILL_STAND_IN_TURN_MS): seen across most of that, it was the slow
  // hand-off, not the beat between the turn's start and the node's answer.
  assert.ok(seen.span >= 2_000, `${what}: the hand-off lasted seconds (the slow turn's knob fired): ${seen.span} ms ${J(seen)}`);
  assert.deepEqual(seen.queued, [], `${what}: never listed as queued`);
  assert.ok(!seen.words.includes("Idle"), `${what}: the head never reads Idle over a message on its way: ${J(seen.words)}`);
  assert.equal(seen.mes, 1, `${what}: drawn once as sent, at the end`);
  assert.equal(seen.most, 1, `${what}: in one place at a time`);
  return id;
}

test("a message to a thread no turn runs in is drawn as sent, never listed as queued", async (t) => {
  // The node takes each turn only seconds after it starts, as a node waking a stopped harness does (live: p90 about
  // 4 s): the thread runs while the message it took is still in its queue.
  const was = process.env.PILL_STAND_IN_TURN_MS;
  process.env.PILL_STAND_IN_TURN_MS = "4000";
  let app;
  try {
    app = await openApp({ signal: t.signal });
    const projects = rows(app.hub, "project").filter((p) => p.state !== "archived");
    assert.ok(projects.length > 0, "the demo has a project");
    const project = projects[0].id;
    // A model a new Home thread runs on at once, as the stand-in node runs it.
    const set = await app.run(`__pill.the().send("workspace.set_default_model", { model: "Sonnet 5.5", harness: "claude-code", effort: "Medium" }).answer`);
    assert.equal(set.ok, true, J(set));
    await eventually(() => rows(app.hub, "workspace")[0]?.default_model?.model === "Sonnet 5.5", "the hub's default model", 5_000);
    await app.until(`__pill.the().row('workspace', 'workspace')?.default_model?.model === 'Sonnet 5.5'`, 5_000);

    step("a brand-new Home thread");
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('#nt-t') && !!document.querySelector('#msg') && !document.querySelector('#th-title')`, 15_000);
    const home = await sendsAsSent(app, "new home thread", "Plan the launch week, new home (slow turn).");

    step("a stopped (warm) Home thread");
    assert.equal(rows(app.hub, "thread").find((x) => x.id === home)?.state, "warm");
    await sendsAsSent(app, "warm home thread", "And the week after, warm home (slow turn).");

    step("an asleep Home thread");
    assert.equal((await app.run(`__pill.the().send("thread.archive", { thread: ${J(home)} }).answer`)).ok, true);
    assert.equal((await app.run(`__pill.the().send("thread.unarchive", { thread: ${J(home)} }).answer`)).ok, true);
    await eventually(() => rows(app.hub, "thread").find((x) => x.id === home)?.state === "asleep", "asleep");
    await app.until(`__pill.the().row('thread', ${J(home)})?.state === 'asleep'`, 10_000);
    await sendsAsSent(app, "asleep home thread", "Then the month, asleep home (slow turn).");

    step("a brand-new project discussion");
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('#msg') && !document.querySelector('#th-title') && !location.hash.includes('thr_')`, 15_000);
    const discussion = await sendsAsSent(app, "new discussion", "Which outcome first, new discussion (slow turn)?");

    step("a stopped (warm) project discussion");
    await sendsAsSent(app, "warm discussion", "And then the next one, warm discussion (slow turn)?");

    step("an asleep project discussion");
    assert.equal((await app.run(`__pill.the().send("thread.archive", { thread: ${J(discussion)} }).answer`)).ok, true);
    assert.equal((await app.run(`__pill.the().send("thread.unarchive", { thread: ${J(discussion)} }).answer`)).ok, true);
    await app.until(`__pill.the().row('thread', ${J(discussion)})?.state === 'asleep'`, 10_000);
    await sendsAsSent(app, "asleep discussion", "Then the quarter, asleep discussion (slow turn)?");

    // A settled thread the member writes in, with no Restore first: it comes back with the message, which is drawn as
    // sent and taken by a turn, with nothing said against it.
    const sendsInSettled = async (what, id, where, words) => {
      assert.equal((await app.run(`__pill.the().send("thread.archive", { thread: ${J(id)} }).answer`)).ok, true);
      await eventually(() => rows(app.hub, "thread").find((x) => x.id === id)?.state === "archived", `${what}: settled`);
      await app.run(`__pill.go({ project: ${J(where)}, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`location.hash.includes(${J(id)}) && !!document.querySelector('.th #msg') && __pill.the().row('thread', ${J(id)})?.state === 'archived'`, 15_000);
      await sendsAsSent(app, what, words);
      const r = rows(app.hub, "thread").find((x) => x.id === id);
      assert.notEqual(r?.state, "archived", `${what}: brought back by the message`);
      assert.equal(await app.run(`document.querySelector('.cmpw[data-refused]')?.textContent ?? ""`), "", `${what}: nothing said against it`);
      await app.until(`__pill.the().row('thread', ${J(id)})?.state !== 'archived'`, 10_000);
    };

    step("a settled Home thread, written in with no Restore first");
    await sendsInSettled("settled home thread", home, null, "Back to the plan, settled home (slow turn).");

    step("a settled project discussion, written in with no Restore first");
    await sendsInSettled("settled discussion", discussion, project, "Back to the outcomes, settled discussion (slow turn)?");

    step("a message with an inline chip to a stopped thread");
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(home)} } })`);
    await app.until(`location.hash.includes(${J(home)}) && !!document.querySelector('.th #msg')`, 15_000);
    await sendsAsSent(app, "chip to warm thread", "look at this, chip warm (slow turn).", { chip: discussion });

    step("a settled discussion of an archived project stays settled: refused, the words back in the composer");
    // A project of its own with nothing running in it, so it can be archived.
    const made = await app.run(`__pill.the().send("project.create", { name: "Old campaign" }).answer`);
    assert.equal(made.ok, true, J(made));
    const old = await eventually(() => rows(app.hub, "project").find((x) => x.name === "Old campaign")?.id, "the new project");
    const talk = await app.run(`__pill.the().send("thread.create", { project: ${J(old)}, title: "Last year's plan" }).answer`);
    assert.equal(talk.ok, true, J(talk));
    const oldTalk = await eventually(() => rows(app.hub, "thread").find((x) => x.project === old && x.title === "Last year's plan")?.id, "its discussion");
    assert.equal((await app.run(`__pill.the().send("thread.archive", { thread: ${J(oldTalk)} }).answer`)).ok, true);
    const archived = await app.run(`__pill.the().send("project.archive", { project: ${J(old)} }).answer`);
    assert.equal(archived.ok, true, J(archived));
    await eventually(() => rows(app.hub, "project").find((x) => x.id === old)?.state === "archived", "the project, archived");
    await app.run(`__pill.go({ project: ${J(old)}, screen: { kind: "thread", id: ${J(oldTalk)} } })`);
    await app.until(`location.hash.includes(${J(oldTalk)}) && !!document.querySelector('.th #msg') && __pill.the().row('thread', ${J(oldTalk)})?.state === 'archived'`, 15_000);
    const refusedWords = "One last thing, archived project.";
    await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); return true; })()`);
    await typeAndSend(app, refusedWords);
    const why = await app.until(`document.querySelector('.cmpw[data-refused]')?.textContent || ""`, 10_000);
    assert.equal(why.trim(), "Its project is archived");
    await app.until(`(document.querySelector('#msg')?.textContent ?? "").includes(${J(refusedWords)})`, 5_000);
    assert.equal(rows(app.hub, "thread").find((x) => x.id === oldTalk)?.state, "archived", "still settled");
    assert.equal(await app.run(`[...document.querySelectorAll('.th article.me')].filter((e) => e.textContent.includes(${J(refusedWords)})).length`), 0, "not drawn as sent");
  } finally {
    await app?.close();
    if (was === undefined) delete process.env.PILL_STAND_IN_TURN_MS;
    else process.env.PILL_STAND_IN_TURN_MS = was;
  }
});
