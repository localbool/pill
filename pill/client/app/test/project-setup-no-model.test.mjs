// A project made before anything is connected (a first run that skipped its harness, no model picked), in a real Chrome on
// a real hub: Create lands in its Project setup discussion, which waits. No turn fails and no notice says one did; over
// the composer, Hive has no model and what to connect is one press away. Its row and the thread's head say it waits, and
// its opening cannot be taken off the queue. Send keeps what was typed. Connected, the setup starts by itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { J, cmd, rows, sleep, waitFor } from "./asks-interactive-world.mjs";
import { OVER, SAID, STRIP, WAITING, connectAgain, createProject, disconnectAll, openPastGuide, pressSend } from "./no-model-world.mjs";

test("a project made with nothing connected waits, never failed, and starts once a model is there", async (t) => {
  const app = await openApp({ bare: true, hover: true, signal: t.signal });
  try {
    const hub = app.hub;
    // A place with room for its turn, so nothing but what is not connected holds the setup.
    cmd(hub, "place.add", { provider: "here", name: "This Mac", kind: "node", where: "here", at_once: 8, when_full: { then: "queue" } });
    disconnectAll(hub);
    await openPastGuide(app);
    const setup = await createProject(app, "First project");
    await app.until(`!!${STRIP}?.querySelector('button')`, 20_000);
    assert.equal(await app.run(`${STRIP}.querySelector('.cmp-model-w').textContent.trim()`), "Hive has no model");
    assert.deepEqual(await app.run(`[...${STRIP}.querySelectorAll('button')].map((b) => b.textContent.trim())`), ["Connect a harness"], "no picker with nothing in it");
    // Long enough for a turn to have been asked for and refused.
    await sleep(2_000);
    const row = rows(hub, "thread").find((r) => r.id === setup);
    assert.ok(!row.last_turn && !row.turn, `no turn failed: ${JSON.stringify(row.last_turn)}`);
    assert.match(row.queued?.[0]?.text ?? "", /^Project setup started for First project\./);
    assert.deepEqual(rows(hub, "notice"), [], "nothing said to have failed");
    assert.doesNotMatch(await app.run(`document.querySelector('.main, .th').textContent`), /Failed|could not start|harness is named/i);

    assert.deepEqual(await app.run(SAID), WAITING);

    // Send with nothing to run it on: nothing goes, the words stay, and the strip is still what says why.
    await pressSend(app, "It is a client's website");
    await sleep(1_000);
    const over = { says: "Hive has no model", buttons: ["Connect a harness"], banner: false, typed: "It is a client's website" };
    assert.deepEqual(await app.run(OVER), over);
    assert.equal(rows(hub, "thread").find((r) => r.id === setup).queued.length, 1, "nothing is queued behind the opening");

    // A default model whose harness is only on offer runs nothing: it is not offered beside what to connect, nor sent on.
    cmd(hub, "harness.add", { name: "offered-harness", version: "1", available: true });
    cmd(hub, "model.add", { name: "Offered", names: { harnesses: [{ harness: "offered-harness", name: "offered" }] } });
    cmd(hub, "workspace.set_default_model", { model: "Offered", harness: "offered-harness" });
    await app.until(`__pill.the().read("settings.defaults", {}).then((d) => !d.runs_on)`, 20_000);
    await sleep(1_500);
    assert.deepEqual(await app.run(OVER), over, "one way out, and no model that cannot run");
    assert.deepEqual(await app.run(SAID), WAITING);
    cmd(hub, "workspace.set_default_model", { model: "" });
    cmd(hub, "model.remove", { model: "Offered" });

    await app.run(`(${STRIP}.querySelector('button').click(), true)`);
    await app.until(`/^#\\/settings\\/models/.test(location.hash)`, 10_000);

    await app.run(`(history.back(), true)`);
    await app.until(`!!${STRIP}?.querySelector('button')`, 20_000);
    connectAgain(hub);
    // Running, it wants nothing more: no strip, and the row says it started.
    await app.until(`!${STRIP} && /^Project setup started$/.test((${SAID}).row ?? '')`, 60_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(`({ over: ${OVER}, said: ${SAID} })`))} ${J(rows(hub, "thread").find((r) => r.id === setup))}`);
    });
    await waitFor("the setup's first turn", () => rows(hub, "thread").find((r) => r.id === setup)?.last_turn ?? null, 60_000).catch((e) => {
      throw new Error(`${e.message}: ${J(rows(hub, "thread").find((r) => r.id === setup))}`);
    });
    assert.notEqual(rows(hub, "thread").find((r) => r.id === setup).last_turn.how, "failed");
    assert.deepEqual(await app.run(`({ strip: !!${STRIP}, head: (${SAID}).head })`), { strip: false, head: "Idle" });
  } finally {
    await app.close();
  }
});
