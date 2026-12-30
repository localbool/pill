// Reloading into the hub's newer app with no page (`src/shell/freshReload.ts`): when a page brought back to the front
// may reload by itself (nothing to lose or interrupt, the hub reached, no loop), the guard of one reload per version a
// minute and none into a version that did not take, the page's own address asked first, a chunk that will not load
// (`chunkReload`) and an app that could not start (`bootReload`) reloaded for only where the page's address answers, and
// the reload itself letting go of a service worker left from an earlier build, never waiting on one for long.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const f = await load("shell/freshReload");

/** A tab's sessionStorage stand-in; `refuse` throws on every write, `drop` takes writes and keeps none. */
const store = ({ refuse = false, drop = false } = {}) => {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      if (refuse) throw new Error("QuotaExceededError");
      if (!drop) m.set(k, String(v));
    },
  };
};
const T0 = 1_765_400_000_000;
/** This page loaded a minute before T0: a guard written since is this page's, one before it the page before's. */
const LOADED = T0 - 60_000;
const moment = (over = {}) => ({ target: "1.2.0", now: T0, loadedAt: LOADED, unsaved: false, recording: false, modal: false, editing: false, waiting: 0, reachable: true, ...over });

test("a page with nothing to lose, its hub reached, may reload by itself; anything else holds it", () => {
  const s = store();
  assert.equal(f.autoReloadHold(moment(), s), null);
  assert.equal(f.autoReloadHold(moment({ reachable: false }), s), "unreachable", "no line or no network: a reload would land nowhere");
  assert.equal(f.autoReloadHold(moment({ waiting: 2 }), s), "waiting");
  assert.equal(f.autoReloadHold(moment({ unsaved: true }), s), "unsaved");
  assert.equal(f.autoReloadHold(moment({ recording: true }), s), "recording");
  assert.equal(f.autoReloadHold(moment({ modal: true }), s), "modal", "a window open over the page");
  assert.equal(f.autoReloadHold(moment({ editing: true }), s), "editing", "a field with the focus");
  assert.equal(f.autoReloadHold(moment(), null), "looped", "no storage for the guard: never by itself");
  // The hub's own update reads the page alone: no guard, so no storage needed.
  assert.equal(f.autoReloadHold(moment(), null, { guard: false }), null);
  assert.equal(f.autoReloadHold(moment({ recording: true }), null, { guard: false }), "recording");
  assert.equal(f.autoReloadHold(moment({ modal: true }), null, { guard: false }), "modal");
  // Holding never writes the guard: only a reload made does.
  assert.equal(s.m.size, 0);
});

test("one reload by itself per version a minute: the same version again within it is a loop, another is not", () => {
  const s = store();
  assert.equal(f.markAutoReload("1.2.0", T0, s), true);
  assert.deepEqual(f.lastAutoReload(s), { target: "1.2.0", at: T0 });
  assert.deepEqual(JSON.parse(s.m.get(f.AUTO_RELOAD_KEY)), { target: "1.2.0", at: T0 });
  assert.equal(f.autoReloadHold(moment({ now: T0 + 1 }), s), "looped");
  assert.equal(f.autoReloadHold(moment({ now: T0 + f.AUTO_RELOAD_MS - 1 }), s), "looped");
  assert.equal(f.autoReloadHold(moment({ now: T0 + f.AUTO_RELOAD_MS }), s), null, "a minute on, once more");
  assert.equal(f.autoReloadHold(moment({ now: T0 - 5_000 }), s), "looped", "a clock that went back counts as within the minute");
  assert.equal(f.autoReloadHold(moment({ now: T0 - 5 * 60_000, loadedAt: T0 - 10 * 60_000 }), s), "looped", "however far it went back");
  assert.equal(f.autoReloadHold(moment({ target: "1.3.0", now: T0 + 1 }), s), null, "a newer version is its own");
  assert.equal(f.autoReloadHold(moment({ now: T0 + f.AUTO_RELOAD_MS }), s, { guard: false }), null);
  assert.equal(f.AUTO_RELOAD_MS, 60_000);
  assert.ok(f.RESUME_MS > 0 && f.RESUME_MS <= 60_000);
});

test("a version this tab reloaded into and is offered still never reloads again: the reload did not take", () => {
  const s = store();
  // The page before this one reloaded into 1.2.0; this page came back, and the hub offers 1.2.0 still.
  assert.equal(f.markAutoReload("1.2.0", LOADED - 1, s), true);
  assert.equal(f.autoReloadHold(moment(), s), "stuck");
  assert.equal(f.autoReloadHold(moment({ now: T0 + 60 * 60_000 }), s), "stuck", "for the rest of the tab's session");
  assert.equal(f.autoReloadHold(moment({ loadedAt: LOADED - 1 }), s), "stuck", "written as this page loaded: still the page before's");
  assert.equal(f.autoReloadHold(moment({ target: "1.3.0" }), s), null, "another version is its own");
  // Holds on the page come first: what is said is what a person could change.
  assert.equal(f.autoReloadHold(moment({ unsaved: true }), s), "unsaved");
  assert.equal(f.autoReloadHold(moment(), s, { guard: false }), null, "the hub's own update is no reload by itself");
});

test("the page's own address is asked before a reload: unreachable, unhealthy or another app's, no reload", async () => {
  const asked = [];
  const answer = (status, body, type = "application/json") => async (url, opts) => {
    asked.push({ url, cache: opts.cache, credentials: opts.credentials, signal: opts.signal instanceof AbortSignal });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": type } });
  };
  const url = "https://hub.example.com/healthz";
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, { ok: true, phase: "healthy", version: "1.2.0" })), "ok", "a hub from before app_version");
  assert.deepEqual(asked[0], { url, cache: "no-store", credentials: "omit", signal: true });
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, { ok: true, app_version: "1.2.0" })), "ok");
  assert.equal(await f.probeHub(url, " 1.2.0 ", answer(200, { ok: true, app_version: "1.2.0 " })), "ok", "as the hub trims it");
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, { ok: true, app_version: null })), "ok", "an unstamped app names none");
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, { ok: true, app_version: "1.1.0" })), "other-app", "the app on disk is not the one offered");
  assert.equal(await f.probeHub(url, "1.2.0", answer(503, { ok: false, phase: "swapping" })), "unreachable", "a hub mid-restart");
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, { ok: false })), "unreachable");
  assert.equal(await f.probeHub(url, "1.2.0", answer(404, "")), "unreachable");
  assert.equal(await f.probeHub(url, "1.2.0", answer(200, "<!doctype html>", "text/html")), "ok", "a static host serving the app alone");
  assert.equal(await f.probeHub(url, "1.2.0", async () => Promise.reject(new TypeError("Failed to fetch"))), "unreachable", "no network");
  const t0 = Date.now();
  const hung = (u, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  assert.equal(await f.probeHub(url, "1.2.0", hung, 200), "unreachable", "an address that never answers");
  assert.ok(Date.now() - t0 < 2_000);
  assert.equal(f.PROBE_MS, 3_000);
  assert.equal(f.MIN_AWAY_MS, 60_000);
});

test("a guard that cannot be kept stops the reload; one that does not read is as none", () => {
  assert.equal(f.markAutoReload("1.2.0", T0, store({ refuse: true })), false, "storage refused");
  assert.equal(f.markAutoReload("1.2.0", T0, store({ drop: true })), false, "storage that keeps nothing");
  assert.equal(f.markAutoReload("1.2.0", T0, null), false);
  for (const torn of ["{", "null", "[]", '{"target":1,"at":2}', '{"target":"1.2.0"}', '{"target":"1.2.0","at":"x"}']) {
    const s = store();
    s.m.set(f.AUTO_RELOAD_KEY, torn);
    assert.equal(f.lastAutoReload(s), null, torn);
    assert.equal(f.autoReloadHold(moment(), s), null, torn);
  }
});

test("with no app named, the page's own address need only answer well: whichever app it serves will do", async () => {
  const answer = (status, body, type = "application/json") => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": type } });
  const url = "https://hub.example.com/healthz";
  for (const target of [undefined, null, "", "  "]) {
    const why = `target ${JSON.stringify(target)}`;
    assert.equal(await f.probeHub(url, target, answer(200, { ok: true, phase: "healthy", app_version: "1.2.0" })), "ok", why);
    assert.equal(await f.probeHub(url, target, answer(200, { ok: true })), "ok", why);
    assert.equal(await f.probeHub(url, target, answer(200, "<!doctype html>", "text/html")), "ok", `${why}: a static host`);
    assert.equal(await f.probeHub(url, target, answer(503, { ok: false, phase: "swapping" })), "unreachable", `${why}: a hub mid-restart`);
    assert.equal(await f.probeHub(url, target, answer(502, "")), "unreachable", why);
    assert.equal(await f.probeHub(url, target, answer(404, "")), "unreachable", why);
    assert.equal(await f.probeHub(url, target, answer(200, { ok: false, app_version: "1.2.0" })), "unreachable", why);
    assert.equal(await f.probeHub(url, target, async () => Promise.reject(new TypeError("Failed to fetch"))), "unreachable", `${why}: refused`);
  }
  const hung = (u, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  assert.equal(await f.probeHub(url, undefined, hung, 50), "unreachable", "an address that never answers");
});

const GONE = new TypeError("Failed to fetch dynamically imported module: https://hub.example.com/assets/x.js");
/** A page a chunk fails on: nothing to lose, its address answering, unless `over` says so. `did` is what was done. */
const chunkPage = (over = {}) => {
  const did = { said: [], offers: [], probes: [], reloads: 0 };
  const s = over.kept ?? store();
  const at = { now: T0, held: false, bundled: false };
  const failed = f.chunkReload({
    notLoaded: (e) => e === GONE,
    catalog: () => false,
    bundled: () => at.bundled,
    held: () => at.held,
    offer: (why) => void did.offers.push(why),
    store: () => s,
    address: () => "https://hub.example.com/healthz",
    probe: async (url) => (did.probes.push(url), "ok"),
    reload: () => void did.reloads++,
    now: () => at.now,
    say: (e) => did.said.push(e),
    ...over,
  });
  return { failed, did, at, s, guard: () => s.getItem(f.CHUNK_RELOAD_KEY) };
};
const nothing = { said: [], offers: [], probes: [], reloads: 0 };

test("a chunk that will not load, its page's address answering and nothing to lose: one reload, its guard kept first", async () => {
  assert.equal(f.CHUNK_RELOAD_KEY, "pill.chunk-reload");
  const order = [];
  const p = chunkPage({ reload: () => order.push(`reload, guard ${p.guard()}`) });
  await p.failed(GONE);
  assert.deepEqual(p.did.probes, ["https://hub.example.com/healthz"]);
  assert.deepEqual(order, [`reload, guard ${T0}`]);
  assert.deepEqual(p.did.offers, []);
});

test("a chunk that threw is said and left; the language's own and a bundled app's are left: none asks or reloads", async () => {
  const threw = new TypeError("nope is not a function");
  const code = chunkPage();
  await code.failed(threw);
  assert.deepEqual(code.did, { ...nothing, said: [threw] });
  const catalog = chunkPage({ catalog: (e) => e === GONE });
  await catalog.failed(GONE);
  assert.deepEqual(catalog.did, nothing);
  // The iOS and Android apps, and the desktop app with no hub on its computer: held or not, nothing is offered either.
  const app = chunkPage();
  app.at.bundled = true;
  app.at.held = true;
  await app.failed(GONE);
  assert.deepEqual(app.did, nothing);
  for (const p of [code, catalog, app]) assert.equal(p.guard(), null);
});

test("a chunk failing within a minute of the last reload for one, or by a clock gone back past it, is left to fail", async () => {
  const p = chunkPage();
  p.s.setItem(f.CHUNK_RELOAD_KEY, String(T0));
  for (const now of [T0, T0 + f.AUTO_RELOAD_MS - 1, T0 - 1, T0 - 60 * 60_000]) {
    p.at.now = now;
    p.at.held = now === T0;
    await p.failed(GONE);
    assert.deepEqual(p.did, nothing, `at ${now - T0} ms`);
  }
  assert.equal(p.guard(), String(T0));
  p.at.now = T0 + f.AUTO_RELOAD_MS;
  await p.failed(GONE);
  assert.equal(p.did.reloads, 1, "a minute on, once more");
  assert.equal(p.guard(), String(T0 + f.AUTO_RELOAD_MS));
  for (const torn of ["", "x", "NaN", "Infinity", "{}"]) {
    const q = chunkPage();
    q.s.setItem(f.CHUNK_RELOAD_KEY, torn);
    await q.failed(GONE);
    assert.equal(q.did.reloads, 1, `a guard that does not read is as none: ${JSON.stringify(torn)}`);
  }
});

test("a page a reload would lose something on offers it at once, its address not asked", async () => {
  const p = chunkPage();
  p.at.held = true;
  const done = p.failed(GONE);
  assert.deepEqual(p.did.offers, ["held"], "in the same call");
  await done;
  assert.deepEqual(p.did, { ...nothing, offers: ["held"] });
  assert.equal(p.guard(), null);
});

test("nothing answering at the page's address: it stays and offers, with no guard, so it reloads once its hub is back", async () => {
  let says = "unreachable";
  const p = chunkPage({ probe: async () => says });
  await p.failed(GONE);
  assert.deepEqual(p.did, { ...nothing, offers: ["unreachable"] });
  assert.equal(p.guard(), null);
  says = "ok";
  await p.failed(GONE);
  assert.equal(p.did.reloads, 1);
  assert.equal(p.guard(), String(T0));

  // An ask that fails outright, or a page with no address to ask, is no answer; and neither holds up the next ask.
  let broken = true;
  for (const over of [{ probe: async () => (broken ? Promise.reject(new Error("no")) : "ok") }, { address: () => (broken ? new URL("/healthz", "null").href : "https://hub.example.com/healthz") }]) {
    broken = true;
    const q = chunkPage(over);
    await q.failed(GONE);
    assert.deepEqual(q.did.offers, ["unreachable"]);
    assert.equal(q.did.reloads, 0);
    broken = false;
    await q.failed(GONE);
    assert.equal(q.did.reloads, 1);
  }
});

test("what changes while the page's address is asked is read again before the reload", async () => {
  const during = async (change, says = "ok") => {
    const p = chunkPage({ probe: async () => (change(p), says) });
    await p.failed(GONE);
    assert.equal(p.did.reloads, 0);
    return p;
  };
  const held = await during((p) => (p.at.held = true));
  assert.deepEqual(held.did.offers, ["held"], "words typed meanwhile");
  assert.equal(held.guard(), null);
  const both = await during((p) => (p.at.held = true), "unreachable");
  assert.deepEqual(both.did.offers, ["held"], "words typed meanwhile, and nothing answering: the words keep the offer up");
  const bundled = await during((p) => (p.at.bundled = true));
  assert.deepEqual(bundled.did.offers, []);
  const recent = await during((p) => p.s.setItem(f.CHUNK_RELOAD_KEY, String(T0)));
  assert.deepEqual(recent.did.offers, [], "reloaded for already");
});

test("a tab that cannot keep the guard never reloads by itself: the reload is offered", async () => {
  const refused = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  for (const [why, over] of [["storage that throws", { store: refused }], ["no storage", { store: () => null }], ["reads that throw", { store: () => ({ getItem: refused, setItem: () => {} }) }]]) {
    const p = chunkPage(over);
    await p.failed(GONE);
    assert.deepEqual(p.did, { ...nothing, offers: ["held"] }, `${why}: not even asked`);
  }
  for (const [why, kept] of [["writes refused", store({ refuse: true })], ["writes dropped", store({ drop: true })]]) {
    const p = chunkPage({ kept });
    await p.failed(GONE);
    assert.equal(p.did.probes.length, 1, why);
    assert.equal(p.did.reloads, 0, why);
    assert.deepEqual(p.did.offers, ["held"], why);
  }
});

test("chunks failing together ask the page's address once, and it is offered, or reloaded, once", async () => {
  for (const [says, want] of [["unreachable", { offers: ["unreachable"], reloads: 0 }], ["ok", { offers: [], reloads: 1 }]]) {
    let answer;
    let asked = 0;
    const p = chunkPage({ probe: () => (asked++, new Promise((r) => (answer = r))) });
    const all = [p.failed(GONE), p.failed(GONE), p.failed(GONE)];
    assert.equal(asked, 1);
    answer(says);
    await Promise.all(all);
    assert.equal(asked, 1);
    assert.deepEqual({ offers: p.did.offers, reloads: p.did.reloads }, want, says);
  }
});

/** A page whose app could not start: its address answering, its tab with no guard, unless `over` says so. */
const bootPage = (over = {}) => {
  const did = { failed: 0, probes: [], reloads: 0 };
  const s = over.kept ?? store();
  const at = { now: T0, bundled: false };
  const again = f.bootReload({
    bundled: () => at.bundled,
    store: () => s,
    address: () => "https://hub.example.com/healthz",
    probe: async (url) => (did.probes.push(url), "ok"),
    reload: () => void did.reloads++,
    now: () => at.now,
    failed: () => void did.failed++,
    ...over,
  });
  return { again, did, at, s, guard: () => s.getItem(f.BOOT_RELOAD_KEY) };
};

test("an app that could not start, its page's address answering: one reload, its guard kept first", async () => {
  assert.equal(f.BOOT_RELOAD_KEY, "pill.boot-reload", "the boot loader's guard keeps the same (public/boot-guard.js)");
  const order = [];
  const p = bootPage({ reload: () => order.push(`reload, guard ${p.guard()}`) });
  await p.again();
  assert.deepEqual(p.did, { failed: 0, probes: ["https://hub.example.com/healthz"], reloads: 0 });
  assert.deepEqual(order, [`reload, guard ${T0}`]);
});

test("an app that could not start where the screens come with it reloads once too, its page's address never asked", async () => {
  const order = [];
  const p = bootPage({ probe: async (url) => (p.did.probes.push(url), "unreachable"), reload: () => order.push(`reload, guard ${p.guard()}`) });
  p.at.bundled = true;
  const done = p.again();
  assert.deepEqual(order, [`reload, guard ${T0}`], "in the same call, its guard kept first");
  await done;
  // The page that comes back fails as well: it says so, until a minute on.
  p.at.now = T0 + 12_000;
  await p.again();
  assert.deepEqual(p.did, { failed: 1, probes: [], reloads: 0 });
  assert.equal(order.length, 1, "never in a loop");
  p.at.now = T0 + f.AUTO_RELOAD_MS;
  await p.again();
  assert.deepEqual(order, [`reload, guard ${T0}`, `reload, guard ${T0 + f.AUTO_RELOAD_MS}`]);
  assert.deepEqual(p.did.probes, []);
});

test("within a minute of a reload for the start or for a chunk, or by a clock gone back past it, a start that fails says so", async () => {
  for (const bundled of [false, true]) {
    for (const key of [f.BOOT_RELOAD_KEY, f.CHUNK_RELOAD_KEY]) {
      const why = `${key}${bundled ? ", the screens with the app" : ""}`;
      for (const now of [T0, T0 + f.AUTO_RELOAD_MS - 1, T0 - 1, T0 - 60 * 60_000]) {
        const p = bootPage();
        p.s.setItem(key, String(T0));
        Object.assign(p.at, { now, bundled });
        await p.again();
        assert.deepEqual(p.did, { failed: 1, probes: [], reloads: 0 }, `${why} at ${now - T0} ms`);
        assert.equal(p.s.getItem(key), String(T0));
      }
      const p = bootPage();
      p.s.setItem(key, String(T0));
      Object.assign(p.at, { now: T0 + f.AUTO_RELOAD_MS, bundled });
      await p.again();
      assert.deepEqual([p.did.failed, p.did.reloads], [0, 1], `${why}: a minute on, once more`);
    }
  }
});

test("nothing answering at the page's address, or no address: a start that fails says so, with no guard kept", async () => {
  for (const [why, over] of [["unreachable", { probe: async () => "unreachable" }], ["an ask that fails", { probe: () => Promise.reject(new Error("no")) }], ["no address", { address: () => new URL("/healthz", "null").href }]]) {
    const p = bootPage(over);
    await p.again();
    assert.equal(p.did.failed, 1, why);
    assert.equal(p.did.reloads, 0, why);
    assert.equal(p.guard(), null, why);
  }
});

test("a tab that cannot keep the guard never reloads for a start that failed: it says so", async () => {
  const refused = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  for (const [why, over] of [["storage that throws", { store: refused }], ["no storage", { store: () => null }], ["reads that throw", { store: () => ({ getItem: refused, setItem: () => {} }) }]]) {
    for (const bundled of [false, true]) {
      const p = bootPage(over);
      p.at.bundled = bundled;
      await p.again();
      assert.deepEqual(p.did, { failed: 1, probes: [], reloads: 0 }, `${why}: not even asked`);
    }
  }
  for (const [why, kept] of [["writes refused", store({ refuse: true })], ["writes dropped", store({ drop: true })]]) {
    for (const bundled of [false, true]) {
      const p = bootPage({ kept });
      p.at.bundled = bundled;
      await p.again();
      assert.deepEqual([p.did.probes.length, p.did.failed, p.did.reloads], [bundled ? 0 : 1, 1, 0], why);
    }
  }
});

test("a start that fails while its page's address is asked asks once; what changed meanwhile is read again", async () => {
  for (const [says, want] of [["unreachable", { failed: 1, reloads: 0 }], ["ok", { failed: 0, reloads: 1 }]]) {
    let answer;
    let asked = 0;
    const p = bootPage({ probe: () => (asked++, new Promise((r) => (answer = r))) });
    const all = [p.again(), p.again(), p.again()];
    assert.equal(asked, 1);
    answer(says);
    await Promise.all(all);
    assert.equal(asked, 1);
    assert.deepEqual({ failed: p.did.failed, reloads: p.did.reloads }, want, says);
  }
  // The chunk that stopped it reloads the page meanwhile: neither a second reload, nor said as failed just before it.
  for (const says of ["ok", "unreachable"]) {
    for (const before of [null, String(T0 - f.AUTO_RELOAD_MS)]) {
      const p = bootPage({ probe: async () => (p.s.setItem(f.CHUNK_RELOAD_KEY, String(T0)), says) });
      if (before) p.s.setItem(f.CHUNK_RELOAD_KEY, before);
      await p.again();
      assert.deepEqual([p.did.failed, p.did.reloads], [0, 0], `${says}, the last one ${before}`);
      assert.equal(p.guard(), null);
    }
  }
  // An old chunk's guard the clock went back past is no reload under way: said, never a "Connecting…" for good.
  const back = bootPage({ probe: async () => ((back.at.now = T0 - 2 * f.AUTO_RELOAD_MS), "ok") });
  back.s.setItem(f.CHUNK_RELOAD_KEY, String(T0 - f.AUTO_RELOAD_MS));
  await back.again();
  assert.deepEqual([back.did.failed, back.did.reloads], [1, 0]);
  // Nor is a guard that no longer reads.
  let reads = true;
  const lost = bootPage({ store: () => (reads ? lost.s : null), probe: async () => ((reads = false), "ok") });
  lost.s.setItem(f.CHUNK_RELOAD_KEY, String(T0 - f.AUTO_RELOAD_MS));
  await lost.again();
  assert.deepEqual([lost.did.failed, lost.did.reloads], [1, 0]);
  // Nor is one for the start itself, kept by another frame of the tab.
  const other = bootPage({ probe: async () => (other.s.setItem(f.BOOT_RELOAD_KEY, String(T0)), "ok") });
  await other.again();
  assert.deepEqual([other.did.failed, other.did.reloads], [1, 0]);
});

test("the chunk's reload and the start's, failing over one chunk: one reload, and nothing said", async () => {
  for (const first of ["chunk", "boot"]) {
    const s = store();
    const answer = {};
    const p = chunkPage({ kept: s, probe: () => new Promise((r) => (answer.chunk = r)) });
    const q = bootPage({ kept: s, probe: () => new Promise((r) => (answer.boot = r)) });
    const both = { chunk: p.failed(GONE), boot: q.again() };
    answer[first]("ok");
    await both[first];
    assert.equal(p.did.reloads + q.did.reloads, 1, first);
    if (first === "boot") continue; // The page is on its way out: what the chunk's ask would do no longer matters.
    answer.boot("ok");
    await both.boot;
    assert.deepEqual([p.did.reloads, q.did], [1, { failed: 0, probes: [], reloads: 0 }]);
  }
});

/** A service worker container stand-in, saying what was done, in order, into `log`. */
const workers = (log, n, { fail = false, hang = false, refuse = false } = {}) => ({
  getRegistrations: () => {
    if (hang) return new Promise(() => {});
    if (fail) return Promise.reject(new Error("SecurityError"));
    return Promise.resolve(Array.from({ length: n }, (_, i) => ({ unregister: () => (log.push(`unregister ${i}`), refuse ? Promise.reject(new Error("no")) : Promise.resolve(true)) })));
  },
});
const caches = (log, names) => ({ keys: () => Promise.resolve(names), delete: (k) => (log.push(`delete ${k}`), Promise.resolve(true)) });

test("a service worker left from an earlier build is let go, with its caches; with none, the caches are left alone", async () => {
  let log = [];
  assert.equal(await f.letGoOfWorkers(workers(log, 0), caches(log, ["a"])), false);
  assert.deepEqual(log, [], "no worker: nothing cleared");
  assert.equal(await f.letGoOfWorkers(undefined, caches(log, ["a"])), false, "no service workers in this browser (an http address)");
  assert.equal(await f.letGoOfWorkers({}, undefined), false);
  log = [];
  assert.equal(await f.letGoOfWorkers(workers(log, 2), caches(log, ["pages", "assets"])), true);
  assert.deepEqual(log, ["unregister 0", "unregister 1", "delete pages", "delete assets"]);
  log = [];
  assert.equal(await f.letGoOfWorkers(workers(log, 1, { refuse: true }), undefined), true, "one that will not go is no failure of the reload");
  assert.equal(await f.letGoOfWorkers(workers(log, 1, { fail: true }), caches(log, ["a"])), false);
});

test("the app's own media stream worker is kept by a reload; any other goes", async () => {
  const log = [];
  const reg = (name, url, at = "active") => ({ [at]: { scriptURL: url }, unregister: () => (log.push(`unregister ${name}`), Promise.resolve(true)) });
  const ours = reg("stream", "https://app.pill.link/pill-stream-sw.js");
  const waiting = reg("stream-next", "https://app.pill.link/pill-stream-sw.js?v=2", "waiting");
  const old = reg("old", "https://app.pill.link/sw.js");
  assert.equal(f.isKeptWorker(ours), true);
  assert.equal(f.isKeptWorker(waiting), true, "a new copy of it waiting to take over");
  assert.equal(f.isKeptWorker(old), false);
  assert.equal(f.isKeptWorker(reg("look-alike", "https://app.pill.link/x/pill-stream-sw.js")), false, "by its whole path, never a name alone");
  assert.equal(f.isKeptWorker({ unregister: () => Promise.resolve(true) }), false);
  const regs = { getRegistrations: () => Promise.resolve([ours, waiting, old]) };
  assert.equal(await f.letGoOfWorkers(regs, caches(log, ["c"])), true);
  assert.deepEqual(log, ["unregister old", "delete c"]);
  const only = [];
  assert.equal(await f.letGoOfWorkers({ getRegistrations: () => Promise.resolve([ours]) }, caches(only, ["c"])), false, "the stream worker alone: nothing to let go");
  assert.deepEqual(only, []);
});

test("the reload lets go of a worker first, and never waits on a browser that does not answer", async () => {
  const log = [];
  await f.freshReload(() => log.push("reload"), () => ({ workers: workers(log, 1), caches: caches(log, ["old"]) }));
  assert.deepEqual(log, ["unregister 0", "delete old", "reload"]);
  const none = [];
  await f.freshReload(() => none.push("reload"), () => ({ workers: undefined, caches: undefined }));
  assert.deepEqual(none, ["reload"]);
  const hung = [];
  const t0 = Date.now();
  await f.freshReload(() => hung.push("reload"), () => ({ workers: workers(hung, 1, { hang: true }), caches: undefined }));
  assert.deepEqual(hung, ["reload"]);
  assert.ok(Date.now() - t0 < 5_000, "reloaded though getRegistrations never answered");
  // A page with no origin of its own (a sandboxed frame): reading its workers throws; it reloads all the same.
  const opaque = [];
  await f.freshReload(() => opaque.push("reload"), () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  });
  assert.deepEqual(opaque, ["reload"]);
  // As it runs in Node: no service workers, no caches to read.
  const bare = [];
  await f.freshReload(() => bare.push("reload"));
  assert.deepEqual(bare, ["reload"]);
});
