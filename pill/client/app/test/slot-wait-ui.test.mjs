// A thread waiting in the queue for a slot, in the page (B44): its live end says why it waits instead of Thinking,
// with Run next, View queue and Cancel wait; the sidebar marks it with a calm clock; and what is written in its
// composer is sent to it as a message (never a steer into a turn that is not running), so it is not lost.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

async function eventually(f, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(150);
  }
}

const button = (words) => `[...document.querySelectorAll('.th .slw button')].find((b) => b.textContent.trim() === ${J(words)})`;

test("a queued thread says why it waits, takes a message, runs next, opens the queue and cancels its wait", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    const load = await eventually(() => rows(app.hub, "thread").find((t) => t.title === "Build queue load test" && t.state === "queued"), "the load test queued behind its model");
    const id = load.id;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);

    // The live end: why it waits, what for, where it stands; never Thinking.
    const seen = await app.until(`(() => {
      const s = document.querySelector('.th .slw');
      if (!s || !s.querySelector('.slw-f')) return null;
      return {
        reason: s.querySelector('.slw-r')?.textContent.trim(),
        facts: s.querySelector('.slw-f')?.textContent,
        buttons: [...s.querySelectorAll('button')].map((b) => b.textContent.trim()),
        thinking: [...document.querySelectorAll('.th .live .pls')].map((p) => p.textContent),
        text: s.textContent,
      };
    })()`, 20_000);
    assert.ok(seen.reason && seen.reason !== "Thinking", J(seen));
    assert.match(seen.facts, /Opus 5\.5/, J(seen));
    assert.match(seen.facts, /#\d+ in queue/, J(seen));
    assert.deepEqual(seen.buttons, ["Run next", "View queue", "Cancel wait"]);
    assert.deepEqual(seen.thinking, [], "no Thinking while it waits");
    assert.doesNotMatch(seen.text, /[·—]/, "no mid-dots or dashes");

    // The sidebar: a calm clock, said as waiting for a slot; not the running mark.
    const mark = await app.until(`(() => {
      const row = [...document.querySelectorAll('.col .row')].find((r) => r.querySelector('.one')?.textContent === 'Build queue load test');
      return row && { wait: row.querySelector('.mk-wait')?.getAttribute('title'), running: !!row.querySelector('.mk .run'), said: row.textContent };
    })()`);
    assert.equal(mark.wait, "Waiting for a slot", J(mark));
    assert.equal(mark.running, false, J(mark));
    assert.match(mark.said, /waiting for a slot/, J(mark));

    // The composer sends, never steers: no Queue or Stop beside Send, and the message is the thread's (in its queue).
    assert.equal(await app.run(`[...document.querySelectorAll('.th .sendc button')].some((b) => b.textContent.trim() === 'Queue' || b.getAttribute('aria-label') === 'Stop')`), false);
    await app.run(`(() => { const t = document.querySelector('#msg'); t.value = 'Use the staging cluster for this run.'; t.dispatchEvent(new InputEvent('input', { bubbles: true })); document.querySelector('.comp').requestSubmit(); })()`);
    await eventually(() => (rows(app.hub, "thread").find((t) => t.id === id)?.queued ?? []).some((m) => m.text.includes("staging cluster")), "the message held for its turn");
    // The queue strip is folded until opened (T5, Composer.tsx `Queued`): its head says how many wait; open it to read its rows.
    await app.until(`Number(document.querySelector('.th .qs .qh .qn')?.textContent) >= 1`);
    await app.run(`(() => { const h = document.querySelector('.th .qs .qh'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await app.until(`[...document.querySelectorAll('.th .qs .qt')].some((m) => m.textContent.includes('staging cluster'))`);
    // A message held for a turn that is not running has no Send now (a steer would miss it); its row's own buttons are drawn.
    assert.ok(await app.run(`!!document.querySelector('.th .qs .qr .qb[aria-label="Remove from queue"]')`), "the held message's row is drawn with its buttons");
    assert.equal(await app.run(`[...document.querySelectorAll('.th .qs .qb')].some((b) => b.textContent.includes('Send now'))`), false);

    // Run next: said to the hub, and the same button says Up next, inert, the focus still on it. The very same
    // element: never taken out and put back. A message queued to the thread right after (a write to its row) once
    // made the page drop and re-read its lists, the entry missing meanwhile, and the button went with it.
    const more = (words) => `__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(words)} })`;
    await app.run(`(() => {
      const b = ${button("Run next")};
      window.__nx = { b, gone: 0 };
      window.__nx.obs = new MutationObserver((ms) => { for (const m of ms) for (const n of m.removedNodes) if (n === b || n.contains?.(b)) window.__nx.gone++; });
      window.__nx.obs.observe(document.querySelector('.th .slw'), { childList: true, subtree: true });
      b.focus();
      b.click();
      ${more("Also log the p99.")};
      return true;
    })()`);
    await eventually(() => rows(app.hub, "queue_entry").find((e) => e.who?.thread === id)?.run_next, "said to run next");
    await eventually(() => (rows(app.hub, "thread").find((t) => t.id === id)?.queued ?? []).some((m) => m.text === "Also log the p99."), "the second message on the thread");
    const nx = `(() => { const b = document.querySelector('.th .slw .slw-nx'); return b?.textContent === 'Up next' && { focused: document.activeElement === b, inert: b.getAttribute('aria-disabled'), tag: b.tagName, same: b === window.__nx.b, gone: window.__nx.gone }; })()`;
    const held = { focused: true, inert: "true", tag: "BUTTON", same: true, gone: 0 };
    assert.deepEqual(await app.until(nx), held);
    // And it stays so while the thread's row keeps changing: another message partway through.
    for (let i = 0; i < 10; i++) {
      if (i === 3) await app.run(`(${more("And the error rate.")}, true)`);
      await sleep(150);
      assert.deepEqual(await app.run(nx), held, `after ${(i + 1) * 150} ms`);
    }
    await eventually(() => (rows(app.hub, "thread").find((t) => t.id === id)?.queued ?? []).some((m) => m.text === "And the error rate."), "the third message on the thread");
    assert.deepEqual(await app.run(nx), held, "after the third message is on the thread");
    await app.run(`(window.__nx.obs.disconnect(), true)`);

    // View queue: the project's queue.
    await app.run(`${button("View queue")}.click()`);
    await app.until(`document.querySelector('.main h1')?.textContent === 'Queue' && location.hash.endsWith('/queue')`);

    // Cancel wait: out of the queue for good (the thread rests; nothing asks for a turn again), and what the member
    // wrote for that turn back in the composer, the focus on it.
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
    await app.until(`!!${button("Cancel wait")}`);
    const mine = (rows(app.hub, "thread").find((t) => t.id === id).queued ?? []).filter((m) => m.by?.kind === "member").map((m) => m.text);
    assert.ok(mine.some((t) => t.includes("staging cluster")), J(mine));
    await app.run(`${button("Cancel wait")}.click()`);
    await eventually(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      return t?.state === "asleep" && !(t.queued ?? []).some((m) => m.by?.kind === "member");
    }, "its wait cancelled and the member's messages taken back");
    assert.equal(rows(app.hub, "queue_entry").some((e) => e.who?.thread === id), false, "no entry left");
    // It stays out: sampled for a while, it never goes back to the queue, and no member message is left to ask for it.
    for (let i = 0; i < 12; i++) {
      await sleep(250);
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      assert.notEqual(t.state, "queued", `back in the queue after ${i * 250} ms`);
      assert.equal((t.queued ?? []).filter((m) => m.by?.kind === "member").length, 0, J(t.queued));
    }
    const draft = await app.until(`(() => { const t = document.querySelector('.th #msg'); return t && t.value && !document.querySelector('.th .slw') && { value: t.value, focused: document.activeElement === t }; })()`);
    for (const t of mine) assert.ok(draft.value.includes(t.trim()), `${J(t)} back in the draft: ${J(draft.value)}`);
    assert.equal(draft.focused, true, "the focus is on the composer");
  } finally {
    await app.close();
  }
});

test("a steer refused because the turn is gone is sent as a message; another refusal gives the words back", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    // The demo keeps this discussion's turns going.
    const busy = await eventually(() => rows(app.hub, "thread").find((t) => t.title === "Queue permissions" && t.state === "running"), "a running discussion", 30_000);
    const id = busy.id;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
    // A running turn: the composer steers (Queue beside Send).
    await app.until(`[...document.querySelectorAll('.th .sendc button')].some((b) => b.textContent.trim() === 'Queue')`, 20_000);
    // The hub refuses the steer as if the turn had just ended (the record's own conflict); every other command goes through.
    await app.run(`(() => {
      const t = __pill.the();
      const real = t.send.bind(t);
      window.__said = [];
      window.__refuse = { why: 'conflict', reason: 'no turn is running in this thread; send the message instead' };
      t.send = (name, args, opts) => {
        if (name === 'thread.steer') { window.__said.push(['steer', args.text]); const r = window.__refuse; return { answer: Promise.resolve({ id: 'stub', ok: false, reason: r.reason, rejected: r }) }; }
        if (name === 'thread.send') window.__said.push(['send', args.text]);
        return real(name, args, opts);
      };
      return true;
    })()`);
    const typeAndSend = (words) => `(() => { const t = document.querySelector('.th #msg'); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); document.querySelector('.th .comp').requestSubmit(); return true; })()`;
    const words = "Check the worker's role before the retry.";
    await app.run(typeAndSend(words));
    await app.until(`window.__said.some(([k, w]) => k === 'send' && w === ${J(words)})`);
    assert.deepEqual(await app.run(`window.__said`), [["steer", words], ["send", words]]);
    // Sent as a message: the record holds it for the thread's next turn (or that turn has already taken it).
    await eventually(() => {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      return (t.queued ?? []).some((m) => m.text === words) || t.state !== "running";
    }, "the message held for the next turn");
    assert.equal(await app.run(`document.querySelector('.th #msg').value`), "", "sent, so the composer is empty");
    assert.equal(await app.run(`!!document.querySelector('.th .cmpw[data-refused]')`), false, "and says nothing went wrong");

    // Any other refusal: nothing is sent, the words come back with why.
    await app.until(`[...document.querySelectorAll('.th .sendc button')].some((b) => b.textContent.trim() === 'Queue')`, 30_000);
    await app.run(`(window.__said = [], window.__refuse = { why: 'invalid', reason: 'a message tags at most 4 roles or models' }, true)`);
    const kept = "Also time the cold start.";
    await app.run(typeAndSend(kept));
    const back = await app.until(`(() => { const a = document.querySelector('.th .cmpw[data-refused]'); return a && { value: document.querySelector('.th #msg').value, why: a.textContent }; })()`);
    assert.equal(back.value, kept);
    assert.ok(back.why.trim(), J(back));
    // Drawn with no live region (the composer goes inert whole behind a modal): said at once by the app's announcer.
    assert.equal(await app.run(`document.querySelector('.th .cmpw[data-refused]').getAttribute('role')`), null);
    await app.until(`(document.querySelector('[data-announcer=urgent]')?.textContent ?? '') === ${J(back.why.trim())}`, 5_000);
    assert.deepEqual(await app.run(`window.__said`), [["steer", kept]]);
  } finally {
    await app.close();
  }
});
