// The native share sheets' places and their pictures (`src/platform/shareTargetSync.ts`): what is sent, when, and what is
// counted as sent, over an app that keeps and forgets pictures as the iOS and Android ones do.
//
//   node --test test/share-target-sync.test.mjs

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { createShareTargetSync, shareThumbnail, stopShareTargetSyncs, SHARE_PICTURES_A_CALL } = await load("platform/shareTargetSync");

const at = (n) => `sha256:${String(n).padStart(64, "0")}`;
const places = (...pictures) => ({ assistantName: "Assistant", projects: pictures.map((p, i) => ({ id: `prj_${i}`, name: `P${i}`, ...(p ? { picture: p } : {}) })) });
/** Lets every promise already due settle (timers are the test's own). */
const settle = async () => {
  for (let i = 0; i < 600; i++) await Promise.resolve();
};

/** An app that keeps the pictures its places name and forgets the rest, and the page's pictures; `t` moves by hand. */
function setup(t, { memory = [], sync, thumbnail = async (src) => (src.includes("bad") ? null : `small(${src})`) } = {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const calls = [];
  const held = new Set();
  const loaded = new Map(memory.map((p) => [p, `src:${p}`]));
  const waiting = new Map();
  const warmed = [];
  const app = async (targets) => {
    calls.push(targets);
    if (sync && !(await sync(targets, calls.length))) return false;
    if (!targets) return held.clear(), true;
    for (const p of Object.keys(targets.pictures ?? {})) held.add(p);
    const named = new Set(targets.projects.map((p) => p.picture));
    for (const p of held) if (!named.has(p)) held.delete(p);
    return true;
  };
  const s = createShareTargetSync({
    sync: app,
    inMemory: (p) => loaded.get(p) ?? null,
    warm: (p) => void warmed.push(p),
    whenRead: (p, give) => {
      waiting.set(p, give);
      return () => waiting.get(p) === give && waiting.delete(p);
    },
    thumbnail,
  });
  const read = (p, src = `src:${p}`) => {
    loaded.set(p, src);
    waiting.get(p)?.(src);
  };
  const pass = async (ms) => {
    await settle();
    mock.timers.tick(ms);
    await settle();
  };
  return { s, calls, held, waiting, warmed, read, pass, pictures: () => calls.map((c) => Object.keys(c?.pictures ?? {}).length) };
}

test("the places go at once; pictures read close together follow in one call, each sent once", async (t) => {
  const { s, calls, held, read, pass, warmed, pictures } = setup(t);
  const all = Array.from({ length: 19 }, (_, i) => at(i));
  s.set(places(...all, null));
  assert.equal(calls.length, 1, "at once, with no picture yet");
  assert.equal(calls[0].pictures, undefined);
  assert.deepEqual(warmed, all, "every picture asked for");
  for (const p of all) {
    read(p);
    await pass(10);
  }
  await pass(150);
  assert.deepEqual(pictures(), [0, 19], "nineteen pictures, one call");
  assert.equal(calls[1].pictures[all[0]], `small(src:${all[0]})`);
  assert.equal(held.size, 19);
  s.set({ ...places(...all), assistantName: "Robo" });
  await pass(500);
  assert.deepEqual(pictures(), [0, 19, 0], "a change of name sends no picture again");
});

test("pictures that keep coming never hold back the first for more than a second", async (t) => {
  const { s, read, pass, pictures } = setup(t);
  const all = Array.from({ length: 20 }, (_, i) => at(i));
  s.set(places(...all));
  for (const p of all) {
    read(p);
    await pass(100);
  }
  assert.ok(pictures().slice(1).some((n) => n > 0), "sent while others still come");
  await pass(1000);
  assert.equal(pictures().reduce((a, b) => a + b), 20);
  assert.ok(pictures().length <= 4, `few calls: ${pictures()}`);
});

test("a picture is counted as sent only once the app kept it", async (t) => {
  let ok = false;
  const { s, pass, pictures, held } = setup(t, { memory: [at(1)], sync: async () => ok });
  s.set(places(at(1)));
  await pass(200);
  assert.deepEqual(pictures(), [0, 1]);
  assert.equal(held.size, 0);
  ok = true;
  s.set({ ...places(at(1)), assistantName: "Robo" });
  await pass(200);
  assert.deepEqual(pictures(), [0, 1, 1], "sent again with the next change");
  assert.ok(held.has(at(1)));
});

test("a refused call is made once more, never a third time, and a later change starts over", async (t) => {
  let ok = false;
  const { s, calls, pass, held } = setup(t, { sync: async () => ok });
  s.set(places());
  await pass(60_000);
  await pass(60_000);
  assert.equal(calls.length, 2, "once more, and no more");
  s.set({ ...places(), assistantName: "Robo" });
  await pass(1000);
  assert.equal(calls.length, 3);
  ok = true;
  await pass(2000);
  assert.equal(calls.length, 4, "the change's own second try");
  assert.equal(calls.at(-1).assistantName, "Robo");
  await pass(60_000);
  assert.equal(calls.length, 4);
  ok = false;
  s.set(places(at(1)));
  await pass(10);
  s.clear();
  await pass(60_000);
  assert.equal(calls.at(-1), null, "none after a sign-out");
  assert.equal(held.size, 0);
});

test("a project given its earlier picture back has it sent again: the app forgot it", async (t) => {
  const { s, pass, held } = setup(t, { memory: [at(1), at(2)] });
  for (const p of [at(1), at(2), at(1)]) {
    s.set(places(p));
    await pass(200);
    assert.deepEqual([...held], [p]);
  }
});

test("changes while a call is under way wait for it, so what the app has is never mistaken", async (t) => {
  const gates = [];
  const { s, calls, pass, held } = setup(t, { memory: [at(1), at(2)], sync: () => new Promise((done) => gates.push(() => done(true))) });
  s.set(places(at(1)));
  await pass(200);
  s.set(places(at(2)));
  s.set(places(at(1)));
  await pass(200);
  assert.equal(calls.length, 1, "one call at a time");
  for (let i = 0; i < 6; i++) {
    gates.shift()?.();
    await pass(200);
  }
  assert.deepEqual([...held], [at(1)]);
  assert.deepEqual(calls.at(-1).projects, places(at(1)).projects);
});

/** An app whose every call waits to be let through, in order. */
function gated(t, options) {
  const gates = [];
  const app = setup(t, { ...options, sync: () => new Promise((done) => gates.push(() => done(true))) });
  const through = async () => {
    while (gates.length) {
      gates.shift()();
      await app.pass(200);
    }
  };
  return { ...app, gates, through };
}

test("the list emptied and filled again while the call that emptied it is under way: every picture goes again", async (t) => {
  const all = [at(1), at(2), at(3)];
  const { s, pass, held, through, gates } = gated(t, { memory: all });
  s.set(places(...all));
  await through();
  assert.equal(held.size, 3);
  s.set(places());
  await pass(10);
  assert.equal(gates.length, 1, "the empty list is on its way");
  s.set(places(...all));
  await through();
  assert.deepEqual([...held].sort(), all, "3 of 3");
});

test("an icon changed and changed back while its call is under way: every picture is there", async (t) => {
  const { s, pass, held, through, gates } = gated(t, { memory: [at(1), at(2), at(3)] });
  s.set(places(at(1), at(2)));
  await through();
  s.set(places(at(3), at(2)));
  await pass(10);
  assert.equal(gates.length, 1);
  s.set(places(at(1), at(2)));
  await through();
  assert.deepEqual([...held].sort(), [at(1), at(2)]);
});

test("stopped as the page signs out: a picture, a change, a second try or a clear after it makes no call", async (t) => {
  const { s, calls, pass, read, waiting } = setup(t, { memory: [at(1)], sync: async () => false });
  s.set(places(at(1), at(2)));
  await pass(10);
  // One picture made small and waiting for its call, one still to be read, and the refused call's second try to come.
  const before = calls.length;
  const give = waiting.get(at(2));
  stopShareTargetSyncs();
  give(`src:${at(2)}`);
  read(at(2));
  s.set(places(at(1), at(2)));
  s.clear();
  await pass(60_000);
  assert.equal(calls.length, before, "nothing written back");
  assert.equal(waiting.size, 0, "nothing waited for");
});

test("stopped while a call is under way or a picture is being made small: nothing follows", async (t) => {
  let made;
  const { s, calls, pass, through, gates } = gated(t, { memory: [at(1)], thumbnail: () => new Promise((done) => (made = done)) });
  s.set(places(at(1)));
  await pass(10);
  assert.equal(gates.length, 1);
  s.stop();
  made("small");
  await through();
  await pass(60_000);
  assert.equal(calls.length, 1);
});

test("pictures are made small one at a time, those no longer named not at all", async (t) => {
  let now = 0;
  let most = 0;
  const seen = [];
  const all = Array.from({ length: 19 }, (_, i) => at(i));
  const { s, pass, held, pictures } = setup(t, {
    memory: all,
    thumbnail: async (src) => {
      seen.push(src);
      most = Math.max(most, ++now);
      await Promise.resolve();
      now--;
      return `small(${src})`;
    },
  });
  s.set(places(...all));
  s.set(places(...all.slice(0, 10)));
  await pass(200);
  await pass(60_000);
  assert.equal(most, 1);
  assert.equal(seen.length, 10, "the nine no longer named are left alone");
  assert.equal(held.size, 10);
  assert.deepEqual(pictures().filter(Boolean), [10], "all in one call");
});

test("a picture sent by the loop leaves no timer behind to send nothing", async (t) => {
  const { s, calls, pass, read, through, held } = gated(t);
  s.set(places(at(1)));
  await pass(10);
  // A change waits for the call under way; the picture that comes meanwhile goes with it.
  s.set({ ...places(at(1)), assistantName: "Robo" });
  read(at(1));
  await pass(10);
  await through();
  await pass(60_000);
  assert.deepEqual([...held], [at(1)]);
  assert.equal(calls.length, 2, "no empty call after them");
});

test("signed out: the app forgets at once, what was under way counts for nothing, and the next sign-in sends all again", async (t) => {
  const gates = [];
  const { s, calls, pass, read, held, waiting } = setup(t, { memory: [at(1)], sync: (targets) => (targets?.pictures && !gates.length ? new Promise((done) => gates.push(() => done(true))) : true) });
  s.set(places(at(1), at(2)));
  await pass(200);
  assert.ok(calls.at(-1).pictures, "a picture under way");
  s.clear();
  assert.equal(calls.at(-1), null, "told at once");
  assert.equal(waiting.size, 0, "nothing waited for any more");
  read(at(2));
  gates[0]();
  await pass(500);
  assert.equal(calls.at(-1), null, "nothing sent after it");
  held.clear();
  s.set(places(at(1), at(2)));
  await pass(200);
  assert.deepEqual([...held].sort(), [at(1), at(2)]);
});

test("many pictures go in turns, and one that cannot be made small is left out, not tried again", async (t) => {
  const n = SHARE_PICTURES_A_CALL * 2 + 3;
  const all = Array.from({ length: n }, (_, i) => at(i));
  const { s, calls, pass, read, held } = setup(t, { memory: all });
  s.set(places(...all, at("bad")));
  read(at("bad"), "bad");
  await pass(200);
  await pass(200);
  assert.ok(calls.every((c) => Object.keys(c.pictures ?? {}).length <= SHARE_PICTURES_A_CALL));
  assert.equal(held.size, n);
  const before = calls.length;
  s.set({ ...places(...all, at("bad")), assistantName: "Robo" });
  await pass(500);
  assert.equal(calls.length, before + 1);
});

test("with no canvas, a small picture goes as it is and a large one not at all", async () => {
  const data = (n) => Buffer.alloc(n, 7).toString("base64");
  assert.equal(await shareThumbnail(`data:image/png;base64,${data(100)}`), data(100));
  assert.equal(await shareThumbnail(`data:image/png;base64,${data(64 * 1024)}`), data(64 * 1024));
  assert.equal(await shareThumbnail(`data:image/png;base64,${data(64 * 1024 + 1)}`), null);
  assert.equal(await shareThumbnail("data:image/png;base64,"), null);
});
