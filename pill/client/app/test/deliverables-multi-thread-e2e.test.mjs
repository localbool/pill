// One file written from two threads, in a real Chromium on the real demo hub (waves/active #42207). Thread A makes a
// file after its first turn and goes on to a second; thread B, in the same project, then commits the file's next
// revision after its own first turn and goes on to a second. The file stays one deliverable, still thread A's, and:
// - thread A keeps its card in its first turn, on its own revision (Rev 1, its words, its bytes in the crop): never
//   moved to its last turn, never a folded row for a revision it did not write, never B's revision;
// - thread B draws the file too, in B's turn that wrote it, on B's revision (Rev 2): with no folded row for A's;
// - the hub's list says so (`thread_revisions`): A's pinned with another thread's after it, B's not.
// An AppDrop build published from both threads (waves/active #44653 N2): thread A's card stays on its Build #1 and says
// its live link now installs Update #2; thread B's is on Update #2 with no such cue and no folded row.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, hubRead, registerKept, uploadKept } from "./deliverables-seed.mjs";
import { SHORT_ASK, newThread, revise, told } from "./deliverables-inline-seed.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wider than the placement's own slack on either side of a turn (deliverablePlacement.ts: 1s before, 2s after). */
const APART_MS = 2_600;

const msgs = `document.querySelector('.th .msgs')`;
const held = (id) => `__pill.the().thread(${J(id)})`;
const card = (id) => `document.querySelector(${J(`.th .msgs .dlc[data-deliverable="${id}"]`)})`;

/** Every card and folded row of the thread: the agent turn it is in (its index among the turns drawn) and its words. */
const LAYOUT = `(() => {
  const m = ${msgs};
  const ags = [...m.querySelectorAll(':scope > article.ag')];
  const where = (el) => { const a = el.closest('article.ag'); return a && a.parentElement === m ? ags.indexOf(a) : -1; };
  const words = (el, sel) => (el.querySelector(sel)?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  return {
    turns: ags.length,
    cards: [...m.querySelectorAll('.dlc')].map((c) => ({ id: c.dataset.deliverable, turn: where(c), rev: words(c, '.dlc-rev'), sum: words(c, '.dlc-sum'), act: words(c, '.dlc-act') })),
    folded: [...m.querySelectorAll('.dlc-folded')].map((c) => ({ id: c.dataset.deliverable, turn: where(c) })),
    loose: m.querySelectorAll(':scope > .dlc-loose').length,
  };
})()`;

/**
 * Brings a card near the screen until `ready` (an expression) holds. The thread holds itself at its end, so one scroll
 * can be undone before the crop's observer sees the card (a crop opens its file only once near the screen): scrolled
 * again until it holds, as deliverables-inline-e2e's loop to the top. On a timeout, says where the card and the scroller
 * stood, what the crop held, and what the page said.
 */
async function nearUntil(app, id, ready, ms = 45_000) {
  const end = Date.now() + ms;
  const bring = `(() => {
    const c = ${card(id)}, m = ${msgs};
    if (!c || !m) return false;
    const cr = c.getBoundingClientRect(), mr = m.getBoundingClientRect();
    m.scrollTop = Math.max(0, m.scrollTop + (cr.top - mr.top) - mr.height / 3);
    return true;
  })()`;
  while (Date.now() < end) {
    await app.run(bring);
    await sleep(450);
    if (await app.run(`!!(${ready})`)) return;
  }
  const seen = await app.run(`(() => {
    const c = ${card(id)}, m = ${msgs};
    const cr = c?.getBoundingClientRect(), mr = m?.getBoundingClientRect();
    return { card: cr && [Math.round(cr.top), Math.round(cr.bottom)], scroller: mr && [Math.round(mr.top), Math.round(mr.bottom)], scrollTop: m?.scrollTop, scrollHeight: m?.scrollHeight, crop: (c?.querySelector('.dlc-crop')?.innerHTML ?? '').slice(0, 800) };
  })()`);
  const errors = (app.said ?? []).filter((x) => x.level === "error").map((x) => x.text.slice(0, 300)).slice(0, 8);
  throw new Error(`not in time: ${ready}; saw ${J(seen)}; the page said ${J(errors)}`);
}

/** Waits for a card's crop to show `re`, brought near the screen until it does. */
async function cropSays(app, id, re, ms = 45_000) {
  await nearUntil(app, id, `${re}.test(${card(id)}?.querySelector('.dlc-crop')?.textContent ?? '')`, ms);
}

async function openThread(app, project, thread) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`${msgs} && ${held(thread)} && !${held(thread)}.loading && ${msgs}.querySelectorAll(':scope > article.ag').length > 0`, 30_000);
}

const md = (title, lines) => Buffer.from(`# ${title}\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`, "utf8");

/** Thread A makes the file after its first turn, then takes a second; thread B commits its next revision after its own first turn, then takes a second. */
async function seedTwoThreads(hub, project) {
  const tag = Date.now().toString(36);
  const a = await newThread(hub, project, `Build A ${tag}`);
  await told(hub, a, SHORT_ASK);
  await sleep(APART_MS);
  const file = registerKept(hub, { project, thread: a, name: "Release notes.md", mime: "text/markdown", bytes: md("Release notes", ["Build one from thread A", "Ships the new inbox"]) });
  await sleep(APART_MS);
  await told(hub, a, SHORT_ASK);
  const b = await newThread(hub, project, `Build B ${tag}`);
  await told(hub, b, SHORT_ASK);
  await sleep(APART_MS);
  revise(hub, b, file, md("Release notes", ["Build two from thread B", "Ships the new inbox and the fix"]), "Build two published");
  await sleep(APART_MS);
  await told(hub, b, SHORT_ASK);
  return { project, a, b, file };
}

test("a file another thread revised: each thread draws it in its own turn, on its own revision", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, listen: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    step("thread A makes the file after its first turn; thread B commits rev 2 after its own first turn");
    const w = await seedTwoThreads(app.hub, project);
    console.log(`seeded ${J(w)}`);

    step("the hub's lists: one file, A's, listed in both threads with what each wrote");
    const ofA = hubRead(app.hub, "deliverables.list", { thread: w.a });
    const ofB = hubRead(app.hub, "deliverables.list", { thread: w.b });
    assert.deepEqual(ofA.deliverables.map((d) => d.id), [w.file], J(ofA));
    assert.deepEqual(ofB.deliverables.map((d) => d.id), [w.file], J(ofB));
    assert.equal(ofB.deliverables[0].thread, w.a, "still thread A's file");
    assert.equal(ofB.deliverables[0].revision_count, 2);
    const ta = ofA.thread_revisions[w.file];
    const tb = ofB.thread_revisions[w.file];
    assert.deepEqual([ta.latest.seq, ta.count, ta.other_thread_later], [1, 1, true], J(ta));
    assert.deepEqual([tb.latest.seq, tb.count, tb.other_thread_later, tb.latest.headline], [2, 1, false, "Build two published"], J(tb));

    step("thread A: its card in its first turn, on Rev 1 and its own bytes; nothing in its second turn, no folded row");
    await openThread(app, project, w.a);
    await app.until(`!!${card(w.file)}`, 30_000);
    await sleep(800);
    const la = await app.run(LAYOUT);
    // The demo draws more than one agent article for a turn; the file stands in the first, never the last.
    assert.ok(la.turns >= 2, J(la));
    assert.deepEqual(la.cards.map((c) => [c.id, c.turn, c.rev, c.sum]), [[w.file, 0, "Rev 1", "First cut"]], `A's card in turn 1, on A's revision: ${J(la)}`);
    assert.deepEqual(la.folded, [], `no folded row for a revision A did not write: ${J(la)}`);
    assert.equal(la.loose, 0, J(la));
    await cropSays(app, w.file, /Build one from thread A/);
    assert.doesNotMatch(await app.run(`${card(w.file)}.querySelector('.dlc-crop').textContent`), /Build two/, "never B's bytes in A's card");

    step("read again (the 20s poll's path): A's card is the same node, still on Rev 1");
    await app.run(`(window.__cardA = ${card(w.file)}, true)`);
    await sleep(21_500);
    assert.equal(await app.run(`window.__cardA === ${card(w.file)}`), true, "the same node after a read");
    assert.equal((await app.run(LAYOUT)).cards[0]?.rev, "Rev 1");

    step("thread B: the file in B's turn that wrote it, on Rev 2, with no folded row for A's");
    await openThread(app, project, w.b);
    await app.until(`!!${card(w.file)}`, 30_000);
    await sleep(800);
    const lb = await app.run(LAYOUT);
    // The demo draws more than one agent article for a turn; the file stands in the first, never the last.
    assert.ok(lb.turns >= 2, J(lb));
    assert.deepEqual(lb.cards.map((c) => [c.id, c.rev, c.sum]), [[w.file, "Rev 2", "Build two published"]], `B's card on B's revision: ${J(lb)}`);
    assert.ok(lb.cards[0].turn >= 0 && lb.cards[0].turn < lb.turns - 1, `B's card in the turn that wrote it, never after B's last: ${J(lb)}`);
    assert.deepEqual(lb.folded, [], `no folded row for A's revision: ${J(lb)}`);
    assert.equal(lb.loose, 0, J(lb));
    await cropSays(app, w.file, /Build two from thread B/);

    step("Open in thread A still opens the live file beside the thread");
    await openThread(app, project, w.a);
    await app.until(`!!${card(w.file)}`, 30_000);
    await app.run(`${card(w.file)}.querySelector('.dlc-act').click()`);
    await app.until(`!!document.querySelector('.th > .dlp section.dlv')`, 15_000);
    await app.until(`/Build two from thread B/.test(document.querySelector('.th > .dlp section.dlv')?.textContent ?? '')`, 30_000);
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    if (errors.length) console.log(`the page said: ${J(errors.slice(0, 10))}`);
  } finally {
    await app.close();
  }
});

// ------------------------------------------------------------------------------------------- an AppDrop build

const RELEASE_MIME = "application/vnd.pill.release+json";
const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/appdrop-release-lab");
const build = (name) => readFileSync(resolve(LAB, `${name}.json`));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Thread A publishes Build #1 after its first turn, then takes a second; thread B publishes Update #2 onto it after its own first turn, then takes a second. */
async function seedTwoBuilds(hub, project) {
  const tag = Date.now().toString(36);
  const a = await newThread(hub, project, `Ship A ${tag}`);
  await told(hub, a, SHORT_ASK);
  await sleep(APART_MS);
  const file = registerKept(hub, { project, thread: a, name: "Tideline.ipa", mime: RELEASE_MIME, bytes: build("ios-r1") });
  await sleep(APART_MS);
  await told(hub, a, SHORT_ASK);
  const b = await newThread(hub, project, `Ship B ${tag}`);
  await told(hub, b, SHORT_ASK);
  await sleep(APART_MS);
  const bytes = build("ios-r2");
  const head = hubRead(hub, "deliverables.get", { deliverable: file })?.head?.id;
  const att = uploadKept(hub, "Tideline.json", RELEASE_MIME, bytes);
  cmd(hub, "deliverable.commit_revision", { deliverable: file, content_ref: { kind: "attachment", attachment: att }, sha256: sha256(bytes), byte_size: bytes.length, summary: "Update 2 published", ...(head ? { expect_head: head } : {}) }, b);
  await sleep(APART_MS);
  await told(hub, b, SHORT_ASK);
  return { project, a, b, file };
}

/** A release card's crop as drawn: its badge (which build), the live-link cue's facts (none: no cue), its folded rows. */
const BUILD = (id) => `(() => {
  const c = ${card(id)};
  const crop = c?.querySelector('.dlc-crop .rbc');
  const cue = crop?.querySelector('[data-superseded="true"]');
  return {
    drawn: !!crop,
    badge: (crop?.querySelector('.rlc-chip.is-badge')?.textContent ?? '').trim(),
    cue: cue ? [...cue.querySelectorAll('li')].map((li) => li.textContent.trim()) : null,
    cueAboveLink: !!cue && cue.closest('.rlc-say')?.nextElementSibling?.classList.contains('rlc-link') === true,
    folded: [...${msgs}.querySelectorAll('.dlc-folded')].map((f) => f.dataset.deliverable),
  };
})()`;

async function drawnBuild(app, id) {
  await nearUntil(app, id, `!!${card(id)}?.querySelector('.dlc-crop .rbc .rlc-chip.is-badge')`);
  await sleep(600);
  return app.run(BUILD(id));
}

test("an AppDrop build another thread updated: A keeps Build #1 with a live-link cue, B shows Update #2", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, listen: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    step("thread A publishes Build #1; thread B publishes Update #2 onto the same build");
    const w = await seedTwoBuilds(app.hub, project);
    console.log(`seeded ${J(w)}`);

    step("the hub's lists: one build, A pinned on its own, B on its update");
    const ofA = hubRead(app.hub, "deliverables.list", { thread: w.a });
    const ofB = hubRead(app.hub, "deliverables.list", { thread: w.b });
    assert.deepEqual(ofA.deliverables.map((d) => d.id), [w.file], J(ofA));
    assert.equal(ofA.deliverables[0].media_type, RELEASE_MIME);
    const ta = ofA.thread_revisions[w.file];
    const tb = ofB.thread_revisions[w.file];
    assert.deepEqual([ta.latest.seq, ta.count, ta.other_thread_later], [1, 1, true], J(ta));
    assert.deepEqual([tb.latest.seq, tb.count, tb.other_thread_later], [2, 1, false], J(tb));

    step("thread A: Build #1 in its first turn, with Live link and Update #2 right above the link; no folded row");
    await openThread(app, project, w.a);
    await app.until(`!!${card(w.file)}`, 30_000);
    const la = await app.run(LAYOUT);
    assert.deepEqual(la.cards.map((c) => [c.id, c.turn]), [[w.file, 0]], J(la));
    const ba = await drawnBuild(app, w.file);
    assert.equal(ba.badge, "Build #1", J(ba));
    assert.deepEqual(ba.cue, ["Live link", "Update #2"], J(ba));
    assert.equal(ba.cueAboveLink, true, J(ba));
    assert.deepEqual(ba.folded, [], J(ba));

    step("thread B: Update #2, no live-link cue, no folded row");
    await openThread(app, project, w.b);
    await app.until(`!!${card(w.file)}`, 30_000);
    const bb = await drawnBuild(app, w.file);
    assert.equal(bb.badge, "Update #2", J(bb));
    assert.equal(bb.cue, null, J(bb));
    assert.deepEqual(bb.folded, [], J(bb));
    const lb = await app.run(LAYOUT);
    assert.ok(lb.cards[0].turn >= 0 && lb.cards[0].turn < lb.turns - 1, `B's card in the turn that published, never after B's last: ${J(lb)}`);
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    if (errors.length) console.log(`the page said: ${J(errors.slice(0, 10))}`);
  } finally {
    await app.close();
  }
});

/** Thread A publishes Build #1 after its first turn, then takes a second; thread B takes its first turn (no build yet). */
async function seedBuildThenB(hub, project) {
  const tag = Date.now().toString(36);
  const a = await newThread(hub, project, `Live A ${tag}`);
  await told(hub, a, SHORT_ASK);
  await sleep(APART_MS);
  const file = registerKept(hub, { project, thread: a, name: "Tideline.ipa", mime: RELEASE_MIME, bytes: build("ios-r1") });
  await sleep(APART_MS);
  await told(hub, a, SHORT_ASK);
  const b = await newThread(hub, project, `Live B ${tag}`);
  await told(hub, b, SHORT_ASK);
  return { project, a, b, file };
}

/** Thread B publishes Update #2 onto the build. */
function publishUpdate(hub, file, b) {
  const bytes = build("ios-r2");
  const head = hubRead(hub, "deliverables.get", { deliverable: file })?.head?.id;
  const att = uploadKept(hub, "Tideline.json", RELEASE_MIME, bytes);
  cmd(hub, "deliverable.commit_revision", { deliverable: file, content_ref: { kind: "attachment", attachment: att }, sha256: sha256(bytes), byte_size: bytes.length, summary: "Update 2 published", ...(head ? { expect_head: head } : {}) }, b);
}

/** The thread's list is read again every 20s (`REREAD_MS`): the open card must learn of B's update within one read. */
const LIVE_MS = 25_000;

test("P2-A: an open release card learns its live link moved on, in place, without being opened again", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, listen: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    step("thread A publishes Build #1; thread B takes a turn, no build yet");
    const w = await seedBuildThenB(app.hub, project);
    console.log(`seeded ${J(w)}`);

    step("thread A open: Build #1, no live-link cue");
    await openThread(app, project, w.a);
    await app.until(`!!${card(w.file)}`, 30_000);
    const before = await drawnBuild(app, w.file);
    assert.equal(before.badge, "Build #1", J(before));
    assert.equal(before.cue, null, J(before));
    // Mark the very card node: it must be the one that changes, never a card drawn anew.
    await app.run(`(${card(w.file)}.__p2a = true, ${card(w.file)}.querySelector('.dlc-crop').__p2a = true)`);

    step("thread B publishes Update #2 while thread A stays open");
    publishUpdate(app.hub, w.file, w.b);
    const t0 = Date.now();
    await nearUntil(
      app,
      w.file,
      `(() => { const c = ${card(w.file)}?.querySelector('.dlc-crop .rbc [data-superseded="true"]'); return !!c && /Update #2/.test(c.textContent); })()`,
      LIVE_MS,
    );
    console.log(`cue shown after ${Date.now() - t0}ms`);

    step("the same card node: still Build #1, now Live link · Update #2 above the link");
    const same = await app.run(`${card(w.file)}?.__p2a === true && ${card(w.file)}.querySelector('.dlc-crop')?.__p2a === true`);
    assert.equal(same, true, "the card was never drawn anew");
    const after = await app.run(BUILD(w.file));
    assert.equal(after.badge, "Build #1", J(after));
    assert.deepEqual(after.cue, ["Live link", "Update #2"], J(after));
    assert.equal(after.cueAboveLink, true, J(after));
    assert.deepEqual(after.folded, [], J(after));
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    if (errors.length) console.log(`the page said: ${J(errors.slice(0, 10))}`);
  } finally {
    await app.close();
  }
});
