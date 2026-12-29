// The Deliverables screen left open while threads deliver (`#80847`): a file registered and committed in another thread
// of the project is on the grid, drawn, within moments, on a phone and on a desktop, never waiting for the list's timed
// read (30 s) nor a reload. So is what moves nothing the list says of a file (a note, a proposal turned down), one put
// away or brought back, another project's on the screen of all of them, and a page. Hidden, the screen reads nothing; it
// is read as it is seen again, on a hub that says nothing of changes too, and so is where each file on it stands: a note
// written meanwhile is on its tile at once. So it is as the line comes back, and as the iOS app says it is in front
// again, whatever its page says then and after, until the app says it was put away, but not from under what lay over it
// a moment. The real app on a real hub. (What is never sent to such a hub is the sync client's to hold:
// client/sync/test/deliverables-watch.test.ts.)

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { openApp } from "./browser.mjs";
import { GRID_ON } from "./deliverables-library-seed.mjs";
import { cmd, hubRead, rows, uploadKept } from "./deliverables-seed.mjs";
import { withHubEnv } from "./integrations-live-node.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** What a change may take to show: well short of the list's own timed read. */
const LIVE_MS = 3_000;

/** A PNG of one colour. */
function png(w, h, [r, g, b]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from([r, g, b])))]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

let app;
let launch;
let taxes;
/** The threads that deliver: none is on the screen. */
const threads = {};
const stop = new AbortController();

const headOf = (id) => hubRead(app.hub, "deliverables.get", { deliverable: id }).head?.id ?? null;
/** A PNG committed (or proposed) on a deliverable, as its thread does it. */
function commit(id, thread, name, colour, state) {
  const bytes = png(320, 200, colour);
  const head = headOf(id);
  const attachment = uploadKept(app.hub, name, "image/png", bytes);
  cmd(app.hub, "deliverable.commit_revision", { deliverable: id, ...(state ? { state } : {}), content_ref: { kind: "attachment", attachment }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary: name, ...(head ? { expect_head: head } : {}) }, thread);
}
/** A PNG delivered in `project` by its thread, registered then committed, as `deliverable_commit` does: its id. */
function deliver(project, name, colour) {
  const thread = threads[project];
  const attachment = uploadKept(app.hub, name, "image/png", png(320, 200, colour));
  const said = J(cmd(app.hub, "deliverable.register", { project, thread, name, media_type: "image/png", source: { kind: "artifact", attachment } }, thread));
  const id = said.match(/"(del_[0-9A-HJKMNP-TV-Z]{26})"/)[1];
  commit(id, thread, name, colour);
  return id;
}
const tile = (id) => `document.querySelector('.dlx-c[data-deliverable="${id}"]')`;
const drawn = (id) => `(() => { const i = ${tile(id)}?.querySelector(".dlx-show[data-drawn] img"); return !!i && i.complete && i.naturalWidth > 0; })()`;
const tokens = (id) => app.run(`[...(${tile(id)}?.querySelectorAll(".dlx-tok") ?? [])].map((e) => e.textContent)`);
/** Waits for `test` in the page, and holds it to `LIVE_MS` from now. */
async function live(test, what) {
  const t0 = performance.now();
  await app.until(test, LIVE_MS).catch(async () => assert.fail(`${what}: not within ${LIVE_MS} ms: ${J(await app.run(`[...document.querySelectorAll(".dlx-c")].map((e) => e.textContent)`))}`));
  console.log(`${what}: ${Math.round(performance.now() - t0)} ms`);
}
const go = (project) => app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "deliverables" } }), true)`);
const leave = () => app.run(`(__pill.go({ project: ${J(launch)}, screen: { kind: "files" } }), true)`);
/** Counts the list's reads from here on (`__lists`). */
const counting = () => app.run(`(() => { const p = __pill.the(); if (!p.__was) { p.__was = p.read; p.read = (name, ...a) => { if (name === "deliverables.list") window.__lists++; return p.__was.call(p, name, ...a); }; } window.__lists = 0; return true; })()`);
const lists = () => app.run(`window.__lists`);
/** The page hidden or seen, as a phone put away and taken out says it. */
const SHOWN = (on) => `(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => ${!on} }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${J(on ? "visible" : "hidden")} }); document.dispatchEvent(new Event("visibilitychange")); return true; })()`;
const shown = (on) => app.run(SHOWN(on));
async function device({ width, height, mobile }) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile });
  await app.send("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await sleep(300);
}

before(async () => {
  app = await withHubEnv(GRID_ON, () => openApp({ bare: true, width: 1440, height: 900, signal: stop.signal }));
  cmd(app.hub, "harness.add", { name: "claude-code", version: "1" });
  [launch, taxes] = ["Launch", "Taxes"].map((name) => {
    cmd(app.hub, "project.create", { name });
    const id = rows(app.hub, "project").find((p) => p.name === name).id;
    cmd(app.hub, "thread.create", { project: id, title: `${name} art`, harness: "claude-code" });
    threads[id] = rows(app.hub, "thread").find((t) => t.title === `${name} art`).id;
    return id;
  });
  for (const [name, colour] of [["Banner.png", [200, 40, 40]], ["Flyer.png", [40, 160, 80]], ["Badge.png", [40, 80, 200]]]) deliver(launch, name, colour);
  await app.until(`__pill.the().status.caughtUp`, 30_000);
  assert.equal(await app.run(`__pill.the().hasFeature("deliverables_watch")`), true, "the hub says it tells of changes");
});
after(async () => {
  await app?.close();
  stop.abort();
});

for (const [where, size] of [
  ["a phone", { width: 412, height: 915, mobile: true }],
  ["a desktop", { width: 1440, height: 900, mobile: false }],
])
  test(`on ${where}, a PNG another thread commits is on the open grid and drawn at once`, { timeout: 120_000 }, async () => {
    await leave();
    await device(size);
    await go(launch);
    await app.until(`document.querySelectorAll(".dlx-c").length >= 3 && document.querySelectorAll(".dlx-show[data-drawn]").length >= 3`, 30_000);
    const had = await app.run(`document.querySelectorAll(".dlx-c").length`);
    await app.run(`(window.__here = true)`);
    // Clear of the read as it opened, so what shows it is the word of the hub.
    await sleep(1_500);
    const id = deliver(launch, "Poster.png", [220, 170, 30]);
    await live(drawn(id), `${where}: the new tile, drawn`);
    assert.equal(await app.run(`document.querySelectorAll(".dlx-c").length`), had + 1);
    assert.equal(await app.run(`document.querySelector(".dlx-c").dataset.deliverable`), id, "newest first");
    assert.equal(await app.run(`window.__here`), true, "the page was never loaded again");

    // A new revision of it: another picture on the same tile.
    const src = await app.run(`${tile(id)}.querySelector("img").src`);
    commit(id, threads[launch], "Poster.png", [30, 170, 220]);
    await live(`${drawn(id)} && ${tile(id)}.querySelector("img").src !== ${J(src)}`, `${where}: its second revision`);
  });

test("what the list says nothing of (a note, a proposal, one turned down) is on its tile at once, however lately it was read", { timeout: 60_000 }, async () => {
  await go(launch);
  const id = deliver(launch, "Cover.png", [90, 90, 90]);
  await live(drawn(id), "the tile");
  const before = await tokens(id);
  cmd(app.hub, "deliverable.note_add", { deliverable: id, revision: headOf(id), selector: { kind: "whole" }, body: "Warmer.", send: true }, threads[launch]);
  await live(`[...${tile(id)}.querySelectorAll(".dlx-tok")].some((e) => e.textContent === "1 note")`, "its note");
  commit(id, threads[launch], "Cover.png", [190, 90, 90], "proposed");
  await live(`[...${tile(id)}.querySelectorAll(".dlx-tok")].some((e) => e.textContent === "Proposal")`, "its proposal");
  const proposal = hubRead(app.hub, "deliverables.get", { deliverable: id }).proposed[0].id;
  cmd(app.hub, "deliverable.resolve_proposal", { revision: proposal, decision: "reject" });
  await live(`![...${tile(id)}.querySelectorAll(".dlx-tok")].some((e) => e.textContent === "Proposal")`, "the proposal turned down");
  assert.ok(!before.includes("1 note"), J(before));
});

test("one put away leaves the open grid at once, and is there again as it is brought back", { timeout: 60_000 }, async () => {
  const id = deliver(launch, "Draft.png", [10, 120, 120]);
  await live(`!!${tile(id)}`, "the tile");
  cmd(app.hub, "deliverable.archive", { deliverable: id });
  await live(`!${tile(id)}`, "put away");
  cmd(app.hub, "deliverable.archive", { deliverable: id, archived: false });
  await live(drawn(id), "brought back");
});

test("another project's delivery leaves a project's screen alone, and shows on the screen of all of them; so does a page", { timeout: 60_000 }, async () => {
  await sleep(1_500);
  await counting();
  const receipt = deliver(taxes, "Receipt.png", [120, 10, 120]);
  await sleep(1_500);
  assert.equal(await lists(), 0, "another project's change asks for nothing here");
  assert.equal(await app.run(`!!${tile(receipt)}`), false);
  await go(null);
  await app.until(drawn(receipt), 20_000);
  await sleep(1_500);
  const invoice = deliver(taxes, "Invoice.png", [120, 60, 10]);
  await live(drawn(invoice), "every project's screen: one of another project");
  await counting();
  cmd(app.hub, "page.create", { project: launch, title: "Launch brief", kind: "markdown", content: "# Launch brief\n" });
  // Whether pages are in the list is the hub's to offer: that they changed is always told.
  await live(`window.__lists > 0`, "every project's screen: a page");
});

test("many deliveries close together are a few reads of the list, and the last is never missed", { timeout: 90_000 }, async () => {
  await go(launch);
  await app.until(`document.querySelectorAll(".dlx-c").length >= 3`, 20_000);
  await sleep(1_500);
  await counting();
  const t0 = performance.now();
  let last;
  for (let n = 0; n < 8; n++) last = deliver(launch, `Sheet ${n}.png`, [n * 20, 100, 200 - n * 20]);
  const took = performance.now() - t0;
  await live(`!!${tile(last)}`, "the last of them");
  await sleep(1_000);
  const read = await lists();
  assert.ok(read >= 1 && read <= Math.ceil(took / 500) + 3, `${read} reads over ${Math.round(took)} ms`);
});

test("hidden, the screen reads nothing; seen again, it is read at once", { timeout: 60_000 }, async () => {
  await sleep(1_500);
  await shown(false);
  await counting();
  const id = deliver(launch, "While away.png", [250, 120, 20]);
  await sleep(1_500);
  assert.deepEqual([await lists(), await app.run(`!!${tile(id)}`)], [0, false], "nothing is read while nobody looks");
  await shown(true);
  await live(drawn(id), "seen again");
});

/** `fn`, on the screen of a client whose hub is from before: a watch that is never told anything. */
async function untold(fn) {
  await leave();
  await app.until(`!document.querySelector(".dlx")`, 10_000);
  await app.run(`(() => { const p = __pill.the(); p.__watch = p.watchDeliverables; p.watchDeliverables = () => () => {}; return true; })()`);
  try {
    await go(launch);
    await app.until(`document.querySelectorAll(".dlx-c").length >= 3 && document.querySelectorAll(".dlx-show[data-drawn]").length >= 3`, 20_000);
    await sleep(1_500);
    return await fn();
  } finally {
    await app.run(`(() => { const p = __pill.the(); p.watchDeliverables = p.__watch; return true; })()`);
  }
}
const says = (id, words) => `[...(${tile(id)}?.querySelectorAll(".dlx-tok") ?? [])].some((e) => e.textContent === ${J(words)})`;
/** A note on the file, which moves nothing the list says of it. */
const note = (id) => cmd(app.hub, "deliverable.note_add", { deliverable: id, revision: headOf(id), selector: { kind: "whole" }, body: "Warmer.", send: true }, threads[launch]);
/** A file on screen whose tile was read moments ago, so nothing but a word that it may have changed has it read again. */
async function fresh(name) {
  const id = deliver(launch, name, [70, 110, 150]);
  await app.run(`(__pill.line.open(), true)`);
  await app.until(drawn(id), 20_000);
  await sleep(1_000);
  return id;
}

test("on a hub that says nothing of changes, coming back still reads the list, and where each file on it stands", { timeout: 60_000 }, () =>
  untold(async () => {
    const noted = await fresh("Noted.png");
    const id = deliver(launch, "Older hub.png", [60, 20, 90]);
    note(noted);
    await sleep(1_500);
    assert.deepEqual([await app.run(`!!${tile(id)}`), await app.run(says(noted, "1 note"))], [false, false], "not told");
    await shown(false);
    await shown(true);
    await live(`${drawn(id)} && ${says(noted, "1 note")}`, "come back to, with a note written meanwhile");
  }));

test("as the line comes back, where each file on screen stands is read with the list, however lately it was", { timeout: 60_000 }, () =>
  untold(async () => {
    const noted = await fresh("Line down.png");
    note(noted);
    await sleep(1_500);
    assert.equal(await app.run(says(noted, "1 note")), false, "not told");
    await app.run(`(__pill.line.open(), true)`);
    await live(says(noted, "1 note"), "the line back, with a note written meanwhile");
  }));

test("put away before the read a change asked for, the screen does not make it; it is read as it is seen again", { timeout: 60_000 }, async () => {
  await leave();
  await go(launch);
  await app.until(`document.querySelectorAll(".dlx-c").length >= 3`, 20_000);
  await sleep(1_500);
  await counting();
  // Said and put away in one turn of the page: the read asked for is still to come.
  await app.run(`(() => { for (const w of __pill.the().deliverablesWatches) w.fn({ rev: 0, project: null, deliverables: [] }); return true; })() && ${SHOWN(false)}`);
  await sleep(1_200);
  assert.equal(await lists(), 0, "not read while nobody looks");
  await shown(true);
  await live(`window.__lists > 0`, "seen again, read");
});

/**
 * The iOS app as the page meets it: its plugin, a vault kept across loads, and what listens for its return (`__resume`) and
 * for its being put away (`__background`; `__expiring`, all that an app before 1.0.4 says of it).
 */
const IOS = `(() => {
  const KEY = "dlw-test-vault";
  const vault = () => JSON.parse(localStorage.getItem(KEY) ?? "{}");
  const keep = (v) => (localStorage.setItem(KEY, JSON.stringify(v)), {});
  const front = (window.__front = new Set());
  window.__resume = (fromBackground = true) => { for (const fn of [...front]) fn({ fromBackground }); return front.size; };
  const backs = new Set();
  window.__background = () => { for (const fn of [...backs]) fn({}); return backs.size; };
  window.__expiring = () => window.dispatchEvent(new Event("pillbackgroundexpiring"));
  // What runs every 30 s, the list's timed read among it, for a test to run without the wait.
  const every = window.setInterval;
  const timed = new Map();
  window.setInterval = (fn, ms, ...a) => { const t = every(fn, ms, ...a); if (ms === 30000) timed.set(t, fn); return t; };
  const clear = window.clearInterval;
  window.clearInterval = (t) => (timed.delete(t), clear(t));
  window.__tick = () => { for (const fn of [...timed.values()]) fn(); return timed.size; };
  const own = {
    addListener: (event, fn) => { const on = { resume: front, background: backs }[event]; on?.add(fn); return Promise.resolve({ remove() { on?.delete(fn); } }); },
    vaultGet: async ({ key }) => ({ value: vault()[key] ?? null }),
    vaultSet: async ({ key, value }) => keep({ ...vault(), [key]: value }),
    vaultDelete: async ({ key }) => { const v = vault(); delete v[key]; return keep(v); },
  };
  const plugin = new Proxy(own, { get: (t, k) => t[k] ?? (k === "then" ? undefined : async () => { throw Object.assign(new Error("not implemented"), { code: "UNIMPLEMENTED" }); }) });
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", registerPlugin: () => plugin };
})();`;

/** `fn`, in the iOS app on a phone. */
async function inIos(fn) {
  await device({ width: 412, height: 915, mobile: true });
  const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source: IOS });
  try {
    await app.send("Page.reload");
    await app.until(`!!window.__resume && typeof __pill !== "undefined" && !!__pill.the?.()?.status?.caughtUp`, 60_000);
    await fn();
  } finally {
    await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
}

test("the iOS app in front again reads the list and where each file stands, though its page says nothing; off the screen it listens no more", { timeout: 120_000 }, () =>
  inIos(async () => {
    let on;
    await untold(async () => {
      on = await app.run(`window.__front.size`);
      const noted = await fresh("In a pocket.png");
      const id = deliver(launch, "Out of it.png", [150, 70, 110]);
      note(noted);
      await sleep(1_500);
      assert.deepEqual([await app.run(`!!${tile(id)}`), await app.run(says(noted, "1 note"))], [false, false], "not told");
      await app.run(`(window.__resume(), true)`);
      await live(`${drawn(id)} && ${says(noted, "1 note")}`, "the app in front again");
    });
    await leave();
    await app.until(`!document.querySelector(".dlx")`, 10_000);
    await sleep(1_500);
    await counting();
    await app.run(`(window.__resume(), true)`);
    await sleep(1_000);
    assert.equal(await lists(), 0, "off the screen, a return reads no list");
    assert.equal(await app.run(`window.__front.size`), on, "the app is listened to once for every screen, not once for each");
  }));

test("back from under Notification Center, never put away, the iOS app reads nothing again; back from the Home Screen it does", { timeout: 120_000 }, () =>
  inIos(() =>
    untold(async () => {
      await fresh("Glanced past.png");
      await counting();
      await app.run(`(window.__resume(false), true)`);
      await sleep(1_500);
      assert.equal(await lists(), 0, "a glance reads nothing");
      await app.run(`(window.__resume(true), true)`);
      await live(`window.__lists > 0`, "back from the Home Screen");
    }),
  ));

test("the iOS app in front again with its page still saying hidden goes on hearing changes and reading on time, until it is put away", { timeout: 120_000 }, () =>
  inIos(async () => {
    await go(launch);
    await app.until(`document.querySelectorAll(".dlx-c").length >= 3`, 20_000);
    await sleep(1_500);
    // The timed read, and nothing else, asks for the list as it runs.
    const ticked = async () => {
      await counting();
      assert.ok((await app.run(`window.__tick()`)) > 0, "the timed read is there to run");
      await sleep(800);
      return lists();
    };
    await shown(false);
    assert.equal(await ticked(), 0, "put away: not on time");

    // In front again, and the page never says so: read at once, even where the app calls it a glance, since it was away.
    await counting();
    await app.run(`(window.__resume(false), true)`);
    await live(`window.__lists > 0`, "back from away, said as a glance");
    assert.equal(await app.run(`document.hidden`), true);
    await sleep(1_500);
    await counting();
    await app.run(`(window.__resume(false), true)`);
    await sleep(1_000);
    assert.equal(await lists(), 0, "in front already: a glance reads nothing");
    const id = deliver(launch, "Page asleep.png", [20, 140, 90]);
    await live(`!!${tile(id)}`, "told of a change, the page still hidden");
    await sleep(1_500);
    assert.ok((await ticked()) > 0, "and read on time");

    // Put away again, the page hidden all along with nothing new to say: only the app says so, at once, or (one before
    // 1.0.4) as its grace in the back ends.
    let later;
    for (const [how, name] of [["__background", "Put away again.png"], ["__expiring", "Put away by an older app.png"]]) {
      await app.run(`(window.__resume(true), true)`);
      await sleep(1_500);
      assert.ok((await ticked()) > 0, `${how}: in front, read on time`);
      await sleep(1_500);
      await app.run(`(window.${how}(), true)`);
      assert.equal(await app.run(`document.hidden`), true);
      await counting();
      later = deliver(launch, name, [140, 20, 90]);
      await sleep(1_500);
      assert.deepEqual([await lists(), await app.run(`!!${tile(later)}`)], [0, false], `${how}: put away, not told`);
      assert.equal(await ticked(), 0, `${how}: nor on time`);
    }

    // The screen opened after the app came back, its page still hidden: in front from its first moment.
    await leave();
    await app.until(`!document.querySelector(".dlx")`, 10_000);
    await app.run(`(window.__resume(true), true)`);
    await go(launch);
    await app.until(tile(later).replace(/^/, "!!"), 20_000);
    await sleep(1_500);
    assert.ok((await ticked()) > 0, "opened after the return: read on time");
    await sleep(1_500);
    const opened = deliver(launch, "Opened after.png", [20, 90, 140]);
    await live(`!!${tile(opened)}`, "opened after the return: told of a change");
    await app.run(`(window.__background(), true)`);

    // Shown, then hidden: the page's own word holds, whatever the app said before.
    const last = deliver(launch, "Last one.png", [90, 140, 20]);
    await app.run(`(window.__resume(true), true)`);
    await shown(true);
    await live(`!!${tile(last)}`, "seen again");
    await shown(false);
    await sleep(1_500);
    assert.equal(await ticked(), 0, "hidden after being seen");
    await shown(true);
  }));
