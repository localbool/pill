// Whether the app is in front, as every screen reads it (`platform/foreground.ts`): the page's word and the iOS and
// Android apps' as one state. Pure: a made-up page, window and app.
//
//   node --test test/foreground.test.mjs      (in pill/client/app, after `npm ci`)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load, loadMany } from "./ts.mjs";

const F = await load("platform/foreground", { "../platform": "const getPlatform = () => globalThis.__fg.platform();" });

/** An event target that counts what listens to it. */
function target(more = {}) {
  const e = Object.assign(new EventTarget(), { count: 0, ...more });
  const [add, remove] = [e.addEventListener.bind(e), e.removeEventListener.bind(e)];
  e.addEventListener = (...a) => (e.count++, add(...a));
  e.removeEventListener = (...a) => (e.count--, remove(...a));
  return e;
}

/** A page, its window and an app (none: a browser), and the signal over them. */
function world({ app = true, visibilityState = "visible", client } = {}) {
  const document = target({ visibilityState });
  const window = target();
  const [resumes, backgrounds] = [new Set(), new Set()];
  const on = (set) => (fn) => (set.add(fn), () => set.delete(fn));
  const platform = app ? { kind: "ios", onResume: on(resumes), onBackground: on(backgrounds) } : null;
  const fg = F.createForeground(() => ({ document, window, platform }), client);
  const got = [];
  return {
    fg, document, window, platform, got,
    listen: () => fg.onEvent((e) => got.push(e.by ?? e.kind)),
    take: () => got.splice(0),
    see: (v) => ((document.visibilityState = v), document.dispatchEvent(new Event("visibilitychange"))),
    fire: (type, more = {}) => window.dispatchEvent(Object.assign(new Event(type), more)),
    resume: (info) => [...resumes].forEach((fn) => fn(info)),
    background: () => [...backgrounds].forEach((fn) => fn()),
    listening: () => document.count + window.count + resumes.size + backgrounds.size,
  };
}

test("M1: put away as the app says it, with the page hidden all along, it is in front no more", () => {
  const w = world();
  w.listen();
  w.see("hidden");
  assert.equal(w.fg.isForeground(), false);
  w.resume({ fromBackground: true });
  assert.equal(w.fg.isForeground(), true, "the app is believed over a page that still says hidden");
  assert.deepEqual(w.take(), ["background", "resumed"]);
  w.background();
  assert.equal(w.fg.isForeground(), false);
  w.background();
  w.see("hidden");
  w.fire("pagehide");
  assert.deepEqual(w.take(), ["background"], "said once, whoever says it after");
});

test("M2: from under what lay over it, a glance while in front; a return when it was away", () => {
  const w = world();
  w.listen();
  w.resume({ fromBackground: false });
  assert.deepEqual([w.take(), w.fg.isForeground()], [["glance"], true]);
  w.see("hidden");
  w.take();
  w.resume({ fromBackground: false });
  assert.deepEqual([w.take(), w.fg.isForeground()], [["resumed"], true], "it was away: back all the same");
  w.resume({ fromBackground: false });
  assert.deepEqual(w.take(), ["glance"], "in front with the page still hidden: a glance again");
  w.background();
  w.take();
  // An app from before it said how.
  w.resume();
  assert.deepEqual(w.take(), ["resumed"]);
});

test("M2: a screen opened after the app came back, its page still hidden, reads it in front from the start", () => {
  const w = world();
  const stop = w.fg.onEvent(() => {}); // as main.tsx keeps it
  w.see("hidden");
  w.resume({ fromBackground: true });
  assert.equal(w.document.visibilityState, "hidden");
  assert.equal(w.fg.isForeground(), true);
  const off = w.listen();
  assert.equal(w.fg.isForeground(), true);
  assert.deepEqual(w.take(), [], "nothing said for listening");
  w.background();
  assert.deepEqual(w.take(), ["background"]);
  off();
  assert.equal(w.fg.isForeground(), false, "a screen gone takes nothing with it");
  stop();
});

test("the page's own word ends the app's: shown, then hidden, is away", () => {
  const w = world();
  w.listen();
  w.see("hidden");
  w.resume({ fromBackground: true });
  w.see("visible");
  assert.equal(w.fg.isForeground(), true);
  w.see("hidden");
  assert.equal(w.fg.isForeground(), false);
  assert.deepEqual(w.take(), ["background", "resumed", "shown", "background"]);
});

test("a browser's return by `focus` or `pageshow` alone counts, never while the page says hidden, nor a window switched back to", () => {
  const w = world({ app: false });
  w.listen();
  w.fire("focus");
  w.fire("pageshow", { persisted: false });
  assert.deepEqual(w.take(), [], "in front all along, and a page's own load");
  w.see("hidden");
  w.take();
  w.fire("focus");
  w.fire("pageshow", { persisted: true });
  assert.deepEqual([w.take(), w.fg.isForeground()], [[], false], "still hidden");
  w.document.visibilityState = "visible";
  w.fire("focus");
  w.fire("focus");
  assert.deepEqual([w.take(), w.fg.isForeground()], [["focus"], true], "once");
  w.fire("pagehide");
  assert.equal(w.fg.isForeground(), false);
  w.fire("pageshow", { persisted: true });
  assert.deepEqual([w.take(), w.fg.isForeground()], [["background", "restored"], true]);
  w.fire("pageshow", { persisted: true });
  assert.deepEqual(w.take(), ["restored"], "restored is always told: a page frozen heard nothing");
  w.fire("pagehide");
  w.fire("pageshow");
  assert.deepEqual(w.take(), ["background", "shown"]);
});

test("listened to only while anyone hears it; with nobody, it is what the page says", () => {
  const w = world({ visibilityState: "hidden" });
  assert.equal(w.fg.isForeground(), false);
  assert.equal(w.listening(), 0);
  const [a, b] = [w.listen(), w.fg.onEvent(() => {})];
  assert.equal(w.listening(), 6, "once, however many hear it");
  w.resume();
  a();
  a();
  assert.equal(w.fg.isForeground(), true);
  b();
  assert.equal(w.listening(), 0);
  assert.equal(w.fg.isForeground(), false, "nobody kept it: the page's word");
  const off = w.listen();
  assert.equal(w.fg.isForeground(), false, "and begun anew from there");
  off();
  // No page at all.
  assert.equal(F.createForeground(() => ({})).isForeground(), true);
});

test("a listener let go by one before it hears nothing more, and one that throws keeps none from hearing", (t) => {
  const w = world();
  const heard = [];
  let off;
  w.fg.onEvent(() => off());
  off = w.fg.onEvent(() => heard.push("let go"));
  w.fg.onEvent(() => {
    throw new Error("its own fault");
  });
  w.listen();
  const error = t.mock.method(console, "error", () => {});
  w.background();
  assert.deepEqual([heard, w.take()], [[], ["background"]]);
  assert.match(error.mock.calls[0].arguments[0].message, /its own fault/, "never swallowed");
});

test("the app's one signal hears the iOS and Android apps alone; a browser's and the desktop's bridge repeats its page", () => {
  const was = ["document", "window"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const [kind, hears] of [["ios", true], ["android", true], ["web", false], ["desktop", false], [null, false]]) {
      const w = world();
      Object.defineProperty(globalThis, "document", { value: w.document, configurable: true });
      Object.defineProperty(globalThis, "window", { value: w.window, configurable: true });
      globalThis.__fg = {
        platform: () => {
          if (!kind) throw new Error("no bridge");
          return { ...w.platform, kind };
        },
      };
      let woken = 0;
      const stop = F.startForeground(() => ({ shown: () => woken++, resumed: () => woken++ }));
      const got = [];
      const off = F.onForegroundEvent((e) => got.push(e.kind));
      w.background();
      assert.equal(F.isForeground(), !hears, String(kind));
      w.see("hidden");
      assert.deepEqual([F.isForeground(), got], [false, ["background"]], String(kind));
      assert.equal(woken, 0, String(kind));
      w.see("visible");
      assert.equal(woken, 1, `${kind}: a return wakes what it was started with`);
      off();
      stop();
      assert.equal(w.listening(), 0, String(kind));
    }
  } finally {
    delete globalThis.__fg;
    for (const [k, d] of was) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
  }
});

test("P2-1: each return wakes the sync client before any listener hears of it, whoever listened first; nothing else does", (t) => {
  const log = [];
  let client = { shown: () => log.push("wake: shown"), resumed: () => log.push("wake: resumed") };
  const w = world({ client: () => client });
  // Screens that listen before a client is started, and after.
  w.fg.onEvent((e) => log.push(e.by ?? e.kind));
  w.fg.onEvent((e) => log.push(e.by ?? e.kind));
  const take = () => log.splice(0);
  w.resume({ fromBackground: false });
  assert.deepEqual(take(), ["glance", "glance"], "never away: `bridgeRuntime.ts` has the line asked");
  w.see("hidden");
  assert.deepEqual(take(), ["background", "background"]);
  w.see("visible");
  assert.deepEqual(take(), ["wake: shown", "shown", "shown"]);
  w.see("hidden");
  take();
  w.resume({ fromBackground: true });
  assert.deepEqual(take(), ["wake: resumed", "resumed", "resumed"], "the page still hidden");
  w.background();
  take();
  w.resume({ fromBackground: false });
  assert.deepEqual(take(), ["wake: resumed", "resumed", "resumed"], "said as a glance, but it was away");
  w.document.visibilityState = "visible";
  w.fire("pagehide");
  take();
  w.fire("focus");
  assert.deepEqual(take(), ["wake: shown", "focus", "focus"]);
  w.fire("pageshow", { persisted: true });
  assert.deepEqual(take(), ["wake: shown", "restored", "restored"]);
  // None started yet, and one whose wake fails: the screens hear all the same.
  client = null;
  w.see("visible");
  assert.deepEqual(take(), ["shown", "shown"]);
  const error = t.mock.method(console, "error", () => {});
  client = { shown: () => assert.fail("no worker") };
  w.see("visible");
  assert.deepEqual(take(), ["shown", "shown"]);
  assert.equal(error.mock.callCount(), 1, "never swallowed");
});

test("P2-1: the app starts its signal with the sync client it has", () => {
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /const stopForeground = startForeground\(started\);/);
  assert.match(readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8"), /export const started = \(\): Pill \| null => pill;/);
});

/**
 * The real sync client (`Pill`) and its line on a made-up socket that holds what is sent until the next turn, as a
 * browser's does; the worker between them only wakes the line and sends what a screen reads. The signal listens first and
 * the client after, as in the app, with the app's bridge saying its own word last (`bridgeRuntime.ts`).
 */
async function lineWorld(t) {
  const [C, Li] = await loadMany(["../../sync/src/client", "../../sync/src/line"]);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 0 });
  const made = [];
  class Socket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    constructor() {
      made.push(this);
    }
    send(data) {
      this.bufferedAmount += data.byteLength;
      setTimeout(() => (this.bufferedAmount = Math.max(0, this.bufferedAmount - data.byteLength)), 0);
    }
    close() {
      this.readyState = 3;
    }
  }
  const line = new Li.Line({ url: "ws://hub.tail/feed", socket: Socket, greet: () => [], frame: () => {}, state: () => {}, waitFirst: 1_000, waitMost: 1_000 });
  line.dial();
  made[0].readyState = 1;
  made[0].onopen({ type: "open" });
  const posted = [];
  let receive;
  const pill = new C.Pill({
    addEventListener: (_type, fn) => (receive = fn),
    postMessage: (m) => {
      posted.push(m.op === "shown" ? (m.visible ? "shown" : "hidden") : m.op);
      if (m.op === "shown" && m.visible) line.nudge();
      if (m.op === "read") line.send({ t: "read" });
    },
  });
  receive({ data: { op: "status", status: { ...pill.status, ready: true, line: "open", caughtUp: true } } });
  const w = world({ client: () => pill });
  w.fg.onEvent((e) => e.kind === "return" && pill.port.postMessage({ op: "read" }));
  const was = ["document", "addEventListener", "removeEventListener"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  t.after(() => {
    line.stop("done");
    for (const [k, d] of was) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
  });
  for (const [k, value] of [["document", w.document], ["addEventListener", w.window.addEventListener], ["removeEventListener", w.window.removeEventListener]]) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  pill.watchPage();
  w.platform.onResume((info) => pill.resumed(info));
  return { w, made, posted };
}

for (const [how, comeBack] of [
  ["`visibilitychange`", (w) => w.see("visible")],
  ["the app's `resume`, its page still hidden", (w) => w.resume({ fromBackground: true })],
]) {
  test(`P2-1: back by ${how}, \`shown\` is posted before a screen's read, and a half-open line is redialled as if nothing were read`, async (t) => {
    await t.test("silent past the dead time: at once", async (t) => {
      const { w, made, posted } = await lineWorld(t);
      w.see("hidden");
      // Asleep: the clock moves, no timer runs.
      t.mock.timers.setTime(60_000);
      comeBack(w);
      assert.deepEqual(posted, ["hidden", "shown", "read"], "once, and first");
      assert.equal(made.length, 2, "redialled at once");
    });
    await t.test("silent for less: after one wait for the ping's answer, not two", async (t) => {
      const { w, made, posted } = await lineWorld(t);
      w.see("hidden");
      t.mock.timers.setTime(5_000);
      comeBack(w);
      assert.deepEqual(posted, ["hidden", "shown", "read"]);
      assert.equal(made.length, 1, "asked first");
      t.mock.timers.tick(4_000);
      assert.equal(made.length, 2, "4 s, never 8");
    });
  });
}
