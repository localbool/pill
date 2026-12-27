// Send while a dictation is still being written down, and hold the tick to swipe up and send at once (waves/active
// #50045), without a page:
// - the swipe's state machine (`dictation/swipeSend.ts`): hold or drag to reveal, arm past 42px, an 8px hysteresis,
//   a drag sideways lets it go, a tap or a release back on the tick is Done;
// - the session (`dictation/session.ts`): `detach` takes a recording being written down from its mic, `stopAndDetach`
//   one still recording (streamed or recorded), the session idle at once and a new recording free to start, the old
//   one's words going only to its handle; a cancel of the session never reaches a detached handle; a refusal keeps the
//   recording for Retry, "Nothing heard" and a missing model never;
// - the streamed upload (`dictation/pcm.ts`) keeps every sample through a refusal and sends it whole again;
// - the words land where the caret stood (`spliceDictated`), spaced as `insertText` spaces them;
// - the outgoing store (`thread/uploadSend.ts`): a message waits on its dictation as on a file, in strict order per
//   lane, its words spliced in and signed, a failure held with Retry only where it can be retried, Edit refused while
//   it is still written down, Cancel letting it go.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load, loadMany } from "./ts.mjs";

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n = 4) => {
  for (let i = 0; i < n; i++) await tick();
};
const step = (what) => console.log(`step: ${what}`);

// ------------------------------------------------------------------------------------------------- swipeSend

test("the swipe: hold or drag up reveals, 42px arms, 34px disarms, sideways lets go, a tap is Done", async () => {
  const S = await load("dictation/swipeSend");
  assert.deepEqual([S.HOLD_REVEAL_MS, S.DRAG_REVEAL_PX, S.ARM_UP_PX, S.DISARM_UP_PX, S.CANCEL_SIDE_PX, S.TAP_RETURN_PX], [180, 10, 42, 34, 72, 28]);

  step("a quick tap: Done");
  let s = S.press(100, 500, 0);
  assert.equal(s.state, "pressing");
  s = S.move(s, 102, 497);
  assert.equal(s.state, "pressing", "a finger's wobble is still a tap");
  assert.equal(S.release(s), "done");
  assert.equal(S.hold(S.press(0, 0, 0), 179).state, "pressing", "not yet held");

  step("held: the pill rises, and a release back on the tick is Done");
  s = S.hold(S.press(100, 500, 0), 180);
  assert.equal(s.state, "revealed");
  assert.equal(S.cueOf("pressing", "revealed"), "tick");
  s = S.move(s, 100, 480);
  assert.equal(S.release(s), "done", "20px up: still on the tick");
  s = S.move(s, 100, 470);
  assert.equal(s.state, "revealed");
  assert.equal(S.release(s), "none", "30px up, not armed: nothing, the recording carries on");

  step("dragged up: revealed at 10px, armed at 42px, with a detent; disarmed only under 34px");
  s = S.move(S.press(100, 500, 0), 100, 490);
  assert.equal(s.state, "revealed", "10px up reveals at once");
  s = S.move(s, 100, 458);
  assert.equal(s.state, "armed");
  assert.equal(S.cueOf("revealed", "armed"), "detent");
  assert.equal(S.pullOf(s), 1);
  s = S.move(s, 100, 464);
  assert.equal(s.state, "armed", "36px: inside the hysteresis, still armed");
  s = S.move(s, 100, 467);
  assert.equal(s.state, "revealed", "33px: disarmed");
  assert.equal(S.cueOf("armed", "revealed"), "tick");
  s = S.move(s, 100, 450);
  assert.equal(S.release(s), "send", "let go armed: sent at once");
  assert.equal(S.release(S.move(S.press(0, 500, 0), 0, 440)), "send", "a fast flick past 42px arms straight from the press");

  step("sideways: let go, whatever it was");
  for (const from of [S.press(100, 500, 0), S.move(S.press(100, 500, 0), 100, 450)]) {
    const off = S.move(from, 172, 450);
    assert.equal(off.state, "aborted");
    assert.equal(S.release(off), "none");
    assert.equal(S.move(off, 100, 450).state, "aborted", "never back once let go");
  }
  assert.equal(S.move(S.press(100, 500, 0), 171, 500).state, "pressing", "71px: not yet");
  assert.equal(S.shows("revealed") && S.shows("armed") && !S.shows("pressing") && !S.shows("aborted"), true);
  assert.equal(S.pullOf(S.move(S.press(0, 500, 0), 0, 479)), 0.5);

  step("Step 4 M3: dragged down off the tick, a release is nothing; a little down is still a tap");
  assert.equal(S.release(S.move(S.press(100, 500, 0), 100, 529)), "none", "29px down");
  assert.equal(S.release(S.move(S.press(100, 500, 0), 100, 520)), "done", "20px down: a tap");
  assert.equal(S.release(S.move(S.hold(S.press(100, 500, 0), 200), 100, 540)), "none", "held, then dragged down");
});

// ------------------------------------------------------------------------------------------------- session

function rig(extra = {}) {
  const later = () => {
    let done;
    let fail;
    const p = new Promise((r, f) => ((done = r), (fail = f)));
    return { p, done, fail };
  };
  const log = { streams: [], recorders: [], sends: [], view: { phase: "idle", owner: null, said: null }, saids: [] };
  const deps = {
    can: () => true,
    getStream: () => {
      const s = { live: true, tracks: [{ stop: () => (s.live = false) }], getTracks: () => s.tracks, wait: later() };
      log.streams.push(s);
      return s.wait.p.then(() => s);
    },
    type: () => "audio/webm;codecs=opus",
    recorder: () => {
      const r = { state: "inactive", mimeType: "audio/webm;codecs=opus", ondataavailable: null, onstop: null, start() { this.state = "recording"; }, stop() { this.state = "inactive"; this.ondataavailable?.({ data: { size: 5 } }); this.onstop?.(); } };
      log.recorders.push(r);
      return r;
    },
    send: (chunks) => {
      const w = later();
      w.chunks = chunks.length;
      log.sends.push(w);
      return w.p;
    },
    now: () => 0,
    ...extra,
  };
  const view = { phase: (p) => (log.view.phase = p), owner: (o) => (log.view.owner = o), since: () => {}, said: (s) => ((log.view.said = s), s && log.saids.push(s)) };
  return { log, deps };
}

function fakeCapture() {
  const w = { results: [], finishes: 0, cancelled: 0, retries: 0, released: 0 };
  const later = () => {
    let done;
    const p = new Promise((r) => (done = r));
    w.results.push(done);
    return p;
  };
  w.finish = async (release) => (w.finishes++, release?.(), later());
  w.retry = () => (w.retries++, later());
  w.release = () => void w.released++;
  w.cancel = () => void w.cancelled++;
  return w;
}

test("detach: a recording being written down leaves its mic; the session is idle at once and the words go to the handle alone", async () => {
  const { createSession } = await load("dictation/session");
  const { log, deps } = rig();
  const session = createSession(deps, { phase: (p) => (log.view.phase = p), owner: (o) => (log.view.owner = o), since: () => {}, said: (s) => (log.view.said = s) });
  const words = [];
  void session.toggle("mic-a", true, (w) => words.push(`a:${w}`), () => {});
  log.streams[0].wait.done();
  await tick();
  assert.equal(session.detach("mic-a"), null, "recording: nothing to detach yet");
  session.stop();
  await tick();
  assert.equal(log.view.phase, "working");
  assert.equal(session.detach("mic-b"), null, "another mic's recording is not this one's");
  const h = session.detach("mic-a");
  assert.ok(h, "taken");
  assert.match(h.id, /^dic_/);
  assert.equal(log.view.phase, "idle", "the session idle at once");
  assert.equal(log.view.owner, null);
  assert.equal(h.state(), "transcribing");
  assert.equal(h.active(), true);
  const changes = [];
  h.listen(() => changes.push(h.state()));

  step("leaving the screen (the mic unmounted: the session cancelled) never reaches it; a new recording starts at once");
  session.cancel();
  void session.toggle("mic-b", true, (w) => words.push(`b:${w}`), () => {});
  log.streams[1].wait.done();
  await tick();
  assert.equal(log.view.phase, "recording");
  assert.equal(log.view.owner, "mic-b");
  log.sends[0].done({ ok: true, text: " the first words ", cleanup_warning: "cleanup timed out" });
  await ticks();
  assert.deepEqual(words, [], "never given to a mic");
  assert.equal(h.state(), "done");
  assert.equal(h.text(), "the first words");
  assert.equal(h.cleanupWarning(), "cleanup timed out");
  assert.deepEqual(changes, ["done"]);
  assert.equal(log.view.said, null, "the mic says nothing of it");
  assert.equal(log.view.owner, "mic-b", "the new recording untouched");
  session.stop();
  await tick();
  log.sends[1].done({ ok: true, text: "second" });
  await ticks();
  assert.deepEqual(words, ["b:second"]);
});

test("a detached recording refused keeps its recording for Retry; nothing heard and no model never retry; Cancel drops its words", async () => {
  const { createSession } = await load("dictation/session");
  const { log, deps } = rig();
  const session = createSession(deps, { phase: () => {}, owner: () => {}, since: () => {}, said: () => {} });
  const take = async (who) => {
    void session.toggle(who, true, () => {}, () => {});
    log.streams.at(-1).wait.done();
    await tick();
    session.stop();
    await tick();
    return session.detach(who);
  };

  step("the provider busy: an error with Retry, sent again from the same recording");
  const h = await take("mic-a");
  log.sends[0].done({ ok: false, error: "the provider answered 429" });
  await ticks();
  assert.equal(h.state(), "error");
  assert.equal(h.error(), "The provider is busy. Try again.");
  assert.equal(h.canRetry(), true);
  h.retry();
  assert.equal(h.state(), "transcribing");
  assert.equal(log.sends.length, 2, "sent again");
  assert.equal(log.sends[1].chunks, 1, "the recording kept whole");
  log.sends[1].done({ ok: true, text: "made it" });
  await ticks();
  assert.equal(h.state(), "done");
  assert.equal(h.text(), "made it");
  assert.equal(h.canRetry(), false);
  h.retry();
  assert.equal(log.sends.length, 2, "a done one is never sent again");

  step("a throw (the line dropped) is retryable too");
  const t = await take("mic-a");
  log.sends[2].fail(new Error("the request timed out"));
  await ticks();
  assert.equal(t.error(), "It took too long. Try again.");
  assert.equal(t.canRetry(), true);

  step("nothing heard, and no model set: no Retry");
  for (const [answer, why] of [
    [{ ok: true, text: "  " }, "Nothing heard"],
    [{ ok: false, needs_setup: true }, "Choose a transcription model first"],
  ]) {
    const n = await take("mic-a");
    log.sends.at(-1).done(answer);
    await ticks();
    assert.equal(n.state(), "error");
    assert.equal(n.error(), why);
    assert.equal(n.canRetry(), false, why);
    const before = log.sends.length;
    n.retry();
    assert.equal(log.sends.length, before);
  }

  step("cancelled while it is written down: its words, coming late, are dropped");
  const c = await take("mic-a");
  c.cancel();
  assert.equal(c.state(), "cancelled");
  assert.equal(c.active(), false);
  log.sends.at(-1).done({ ok: true, text: "late" });
  await ticks();
  assert.equal(c.state(), "cancelled");
  assert.equal(c.text(), null);
});

test("stopAndDetach: a recording still recording is stopped and taken, its last piece kept, the mic let go", async () => {
  const { createSession } = await load("dictation/session");

  step("the recorder: its last piece (given as it stops) goes with it, the stream closed");
  const { log, deps } = rig();
  const session = createSession(deps, { phase: (p) => (log.view.phase = p), owner: () => {}, since: () => {}, said: (s) => (log.view.said = s) });
  const words = [];
  void session.toggle("mic-a", true, (w) => words.push(w), () => {});
  assert.equal(session.stopAndDetach("mic-a"), null, "starting: nothing yet");
  log.streams[0].wait.done();
  await tick();
  assert.equal(session.stopAndDetach("mic-b"), null);
  const h = session.stopAndDetach("mic-a");
  assert.ok(h);
  assert.equal(log.view.phase, "idle", "idle at once");
  assert.equal(log.recorders[0].state, "inactive", "the recorder stopped");
  assert.equal(log.streams[0].live, false, "the microphone let go");
  assert.equal(log.sends.length, 1);
  assert.equal(log.sends[0].chunks, 1, "the piece given as it stopped is in it");
  log.sends[0].done({ ok: true, text: "said fast" });
  await ticks();
  assert.equal(h.text(), "said fast");
  assert.deepEqual(words, [], "never to the mic");
  assert.equal(log.view.said, null);

  step("Done, then Send before the recorder's stop event: the last piece, still to come, is waited for");
  for (const earlier of [0, 2]) {
    const r = rig();
    const make = r.deps.recorder;
    // A browser's recorder: `stop` ends it at once, its last piece and its stop event come after.
    r.deps.recorder = () => Object.assign(make(), { stop() { assert.notEqual(this.state, "inactive", "stopped once"); this.state = "inactive"; } });
    const s = createSession(r.deps, { phase: (p) => (r.log.view.phase = p), owner: () => {}, since: () => {}, said: (x) => (r.log.view.said = x) });
    const given = [];
    void s.toggle("mic-a", true, (w) => given.push(w), () => {});
    r.log.streams[0].wait.done();
    await tick();
    const rec = r.log.recorders[0];
    for (let i = 0; i < earlier; i++) rec.ondataavailable({ data: { size: 5 } });
    s.stop();
    assert.equal(r.log.view.phase, "recording", "until the recorder's stop event");
    const late = s.stopAndDetach("mic-a");
    assert.ok(late);
    assert.equal(r.log.view.phase, "idle", "idle at once");
    await ticks();
    assert.equal(late.state(), "transcribing", `${earlier} earlier pieces: waiting for the last one`);
    assert.equal(r.log.sends.length, 0, "nothing sent without it");
    rec.ondataavailable({ data: { size: 5 } });
    rec.onstop();
    assert.equal(r.log.streams[0].live, false, "the microphone let go");
    assert.equal(r.log.sends.length, 1);
    assert.equal(r.log.sends[0].chunks, earlier + 1, "every piece sent");
    r.log.sends[0].done({ ok: true, text: "to the end" });
    await ticks();
    assert.equal(late.text(), "to the end");
    assert.deepEqual(given, [], "never to the mic");
    assert.equal(r.log.view.said, null);
  }

  step("the same, cancelled before the stop event: the microphone let go, nothing sent");
  const r4 = rig();
  const make4 = r4.deps.recorder;
  r4.deps.recorder = () => Object.assign(make4(), { stop() { this.state = "inactive"; } });
  const s4 = createSession(r4.deps, { phase: () => {}, owner: () => {}, since: () => {}, said: () => {} });
  void s4.toggle("mic-a", true, () => {}, () => {});
  r4.log.streams[0].wait.done();
  await tick();
  s4.stop();
  const h4 = s4.stopAndDetach("mic-a");
  h4.cancel();
  assert.equal(r4.log.streams[0].live, false);
  r4.log.recorders[0].ondataavailable?.({ data: { size: 5 } });
  r4.log.recorders[0].onstop?.();
  await ticks();
  assert.equal(h4.state(), "cancelled");
  assert.equal(r4.log.sends.length, 0);

  step("Done, and the stop event already in: being written down, so `detach`'s to take, not `stopAndDetach`'s");
  const r5 = rig();
  const s5 = createSession(r5.deps, { phase: (p) => (r5.log.view.phase = p), owner: () => {}, since: () => {}, said: () => {} });
  void s5.toggle("mic-a", true, () => {}, () => {});
  r5.log.streams[0].wait.done();
  await tick();
  s5.stop();
  assert.equal(r5.log.view.phase, "working");
  assert.equal(s5.stopAndDetach("mic-a"), null);
  assert.ok(s5.detach("mic-a"));

  step("a streamed capture: finished by the handle, the microphone let go once it has what it holds; Cancel calls it off");
  const cap = fakeCapture();
  const r2 = rig({ capture: async () => cap });
  const s2 = createSession(r2.deps, { phase: (p) => (r2.log.view.phase = p), owner: () => {}, since: () => {}, said: () => {} });
  void s2.toggle("mic-a", true, () => {}, () => {});
  r2.log.streams[0].wait.done();
  await tick();
  assert.equal(r2.log.view.phase, "recording");
  const sh = s2.stopAndDetach("mic-a");
  assert.equal(r2.log.view.phase, "idle");
  await tick();
  assert.equal(cap.finishes, 1, "the capture finished");
  assert.equal(r2.log.streams[0].live, false, "let go once it had what it held");
  // A new recording on the session while the old one is written down.
  void s2.toggle("mic-b", true, () => {}, () => {});
  r2.log.streams[1].wait.done();
  await tick();
  assert.equal(r2.log.view.phase, "recording");
  cap.results[0]({ ok: false, error: "local runner failed" });
  await ticks();
  assert.equal(sh.error(), "The model failed on the hub. Try again.");
  assert.equal(sh.canRetry(), true, "the samples still kept");
  assert.equal(cap.released, 0, "nothing let go while it may be retried");
  sh.retry();
  assert.equal(cap.retries, 1, "sent whole again from the samples kept");
  cap.results[1]({ ok: true, text: "streamed and retried" });
  await ticks();
  assert.equal(sh.text(), "streamed and retried");
  assert.equal(cap.released, 1, "let go once written down");
  assert.equal(r2.log.streams[1].live, true, "the new recording's microphone untouched");

  step("cancelled before it is written down");
  const cap3 = fakeCapture();
  const r3 = rig({ capture: async () => cap3 });
  const s3 = createSession(r3.deps, { phase: () => {}, owner: () => {}, since: () => {}, said: () => {} });
  void s3.toggle("mic-a", true, () => {}, () => {});
  r3.log.streams[0].wait.done();
  await tick();
  const h3 = s3.stopAndDetach("mic-a");
  h3.cancel();
  assert.equal(cap3.cancelled, 1, "called off");
  assert.equal(r3.log.streams[0].live, false);
  cap3.results[0]?.({ ok: true, text: "never" });
  await ticks();
  assert.equal(h3.state(), "cancelled");
});

test("a recorder that ends by an error, with or without a stop after it, is finished once with every piece", async () => {
  const { createSession, ERROR_STOP_MS } = await load("dictation/session");
  // A recorder whose `stop` gives nothing by itself, a clock that runs only when told, and one recording going with
  // `earlier` pieces in.
  const recording = async (earlier) => {
    const waits = new Set();
    const r = rig({
      after: (ms, fn) => {
        assert.equal(ms, ERROR_STOP_MS);
        waits.add(fn);
        return () => waits.delete(fn);
      },
    });
    const make = r.deps.recorder;
    r.deps.recorder = () => Object.assign(make(), { onerror: null, stop() { assert.notEqual(this.state, "inactive", "stopped once"); this.state = "inactive"; } });
    const session = createSession(r.deps, { phase: (p) => (r.log.view.phase = p), owner: () => {}, since: () => {}, said: (s) => (r.log.view.said = s) });
    const words = [];
    void session.toggle("mic-a", true, (w) => words.push(w), () => {});
    r.log.streams[0].wait.done();
    await tick();
    const rec = r.log.recorders[0];
    const piece = () => rec.ondataavailable?.({ data: { size: 5 } });
    for (let i = 0; i < earlier; i++) piece();
    return {
      ...r, session, words, waits, rec, piece,
      fail: () => ((rec.state = "inactive"), rec.onerror?.()),
      elapse: () => [...waits].forEach((fn) => (waits.delete(fn), fn())),
    };
  };

  step("at the mic, an error alone: finished with the pieces it has, the microphone let go");
  const a = await recording(2);
  a.fail();
  assert.equal(a.waits.size, 1, "its last piece given time to come");
  a.session.stop();
  assert.equal(a.log.sends.length, 0);
  a.elapse();
  assert.equal(a.log.view.phase, "working");
  assert.equal(a.log.streams[0].live, false);
  assert.equal(a.log.sends[0].chunks, 2);
  a.log.sends[0].done({ ok: true, text: "what there was" });
  await ticks();
  assert.deepEqual(a.words, ["what there was"]);
  assert.equal(a.log.view.phase, "idle");

  step("at the mic, an error before any piece: nothing heard, idle, the microphone let go");
  const b = await recording(0);
  b.fail();
  b.elapse();
  await ticks();
  assert.equal(b.log.view.phase, "idle");
  assert.equal(b.log.view.said.why, "Nothing heard");
  assert.equal(b.log.streams[0].live, false);
  assert.equal(b.log.sends.length, 0);

  step("the last piece and the stop after the error: finished at the stop, once, with that piece");
  const c = await recording(1);
  c.fail();
  c.piece();
  const stop = c.rec.onstop;
  stop();
  assert.equal(c.waits.size, 0, "nothing left to wait for");
  assert.equal(c.rec.onstop, null);
  assert.equal(c.log.sends.length, 1);
  assert.equal(c.log.sends[0].chunks, 2);

  step("sent before the error event, after it, and after Done: the handle ends with the pieces it has");
  for (const when of ["before the error event", "after it", "after Done"]) {
    for (const earlier of [0, 2]) {
      const d = await recording(earlier);
      if (when === "after Done") d.session.stop();
      if (when === "after it") d.fail();
      else d.rec.state = "inactive";
      const h = d.session.stopAndDetach("mic-a");
      assert.ok(h, when);
      assert.equal(d.log.view.phase, "idle");
      if (when !== "after it") d.fail();
      await ticks();
      assert.equal(h.state(), "transcribing", `${when}: its last piece may still come`);
      d.elapse();
      assert.equal(d.log.streams[0].live, false, `${when}: the microphone let go`);
      assert.equal(d.log.sends.length, earlier ? 1 : 0);
      if (earlier) {
        assert.equal(d.log.sends[0].chunks, earlier);
        d.log.sends[0].done({ ok: true, text: "kept" });
      }
      await ticks();
      if (earlier) assert.equal(h.text(), "kept");
      else assert.equal(h.error(), "Nothing heard");
      assert.deepEqual(d.words, [], "never to the mic");
    }
  }

  step("sent after the error, its last piece and stop then coming: every piece sent, once");
  const e = await recording(1);
  e.fail();
  const he = e.session.stopAndDetach("mic-a");
  e.piece();
  e.rec.onstop();
  assert.equal(e.waits.size, 0);
  assert.equal(e.log.sends.length, 1);
  assert.equal(e.log.sends[0].chunks, 2);
  e.log.sends[0].done({ ok: true, text: "to the end" });
  await ticks();
  assert.equal(he.text(), "to the end");

  step("cancelled while it waits, at the mic or at the handle: nothing sent, nothing waited for");
  for (const sent of [false, true]) {
    const f = await recording(2);
    f.fail();
    const h = sent ? f.session.stopAndDetach("mic-a") : null;
    if (h) h.cancel();
    else f.session.cancel();
    assert.equal(f.waits.size, 0);
    assert.equal(f.log.streams[0].live, false);
    await ticks();
    assert.equal(f.log.sends.length, 0);
    assert.equal(f.log.view.phase, "idle");
  }

  step("an error while it still records ends nothing");
  const g = await recording(1);
  g.rec.onerror();
  assert.equal(g.waits.size, 0);
  assert.equal(g.log.view.phase, "recording");

  step("the browser's own timer, where the host hands none in");
  const t = rig();
  const own = createSession(t.deps, { phase: (p) => (t.log.view.phase = p), owner: () => {}, since: () => {}, said: () => {} });
  void own.toggle("mic-a", true, () => {}, () => {});
  t.log.streams[0].wait.done();
  await tick();
  t.log.recorders[0].state = "inactive";
  t.log.recorders[0].onerror();
  await new Promise((r) => setTimeout(r, ERROR_STOP_MS + 100));
  assert.equal(t.log.view.phase, "idle");
  assert.equal(t.log.streams[0].live, false);
});

test("a recorder that refuses to start leaves its mic idle, the microphone let go, and says so; the next press records", async () => {
  const { createSession } = await load("dictation/session");
  // The recorder reached at once (a hub that takes recordings whole), or after a capture that could not start.
  for (const capture of [undefined, async () => null, async () => Promise.reject(new Error("no audio worklet"))]) {
    for (const name of ["NotSupportedError", "InvalidStateError"]) {
      const { log, deps } = rig(capture ? { capture } : {});
      const make = deps.recorder;
      let refuse = true;
      const heard = {};
      deps.recorder = () => {
        const r = Object.assign(make(), { onerror: null });
        if (!refuse) return r;
        return Object.assign(r, {
          start() {
            Object.assign(heard, { piece: this.ondataavailable, stop: this.onstop, error: this.onerror });
            throw new DOMException("There was an error starting the MediaRecorder.", name);
          },
        });
      };
      const session = createSession(deps, { phase: (p) => (log.view.phase = p), owner: (o) => (log.view.owner = o), since: () => {}, said: (s) => (log.view.said = s) });
      const words = [];
      const press = () => session.toggle("mic-a", true, (w) => words.push(w), () => {});

      step(`${name}: the press ends, idle, the microphone let go, the mic says why`);
      const pressed = press();
      assert.equal(log.view.phase, "starting");
      log.streams[0].wait.done();
      await pressed;
      assert.equal(session.phase(), "idle");
      assert.deepEqual([log.view.phase, log.view.owner], ["idle", null]);
      assert.equal(log.streams[0].live, false);
      assert.deepEqual(log.view.said, { owner: "mic-a", why: "No microphone access" });

      step("nothing of it is heard any more, and nothing is left to send");
      const [refused] = log.recorders;
      assert.ok(heard.piece && heard.stop && heard.error, "it was listened to as it started");
      assert.deepEqual([refused.ondataavailable, refused.onstop, refused.onerror], [null, null, null]);
      assert.equal(session.stopAndDetach("mic-a"), null);
      assert.equal(log.sends.length, 0);

      step("the next press records, and its words come");
      refuse = false;
      const again = press();
      assert.equal(log.view.said, null, "what it said is put away");
      log.streams[1].wait.done();
      await again;
      assert.equal(log.view.phase, "recording");
      assert.equal(log.streams[1].live, true);
      session.stop();
      assert.equal(log.sends.length, 1);
      log.sends[0].done({ ok: true, text: "second try" });
      await ticks();
      assert.deepEqual(words, ["second try"]);
      assert.equal(log.view.phase, "idle");
      assert.equal(log.streams[1].live, false);
    }
  }
});

test("a recording written down at its mic, refused, keeps nothing for a retry; the mic says why as ever", async () => {
  const { createSession } = await load("dictation/session");
  const cap = fakeCapture();
  const { log, deps } = rig({ capture: async () => cap });
  const session = createSession(deps, { phase: (p) => (log.view.phase = p), owner: () => {}, since: () => {}, said: (s) => (log.view.said = s) });
  void session.toggle("mic-a", true, () => {}, () => {});
  log.streams[0].wait.done();
  await tick();
  session.stop();
  await tick();
  cap.results[0]({ ok: false, error: "the provider answered 429" });
  await ticks();
  assert.deepEqual(log.view.said, { owner: "mic-a", why: "The provider is busy. Try again." });
  assert.equal(cap.released, 1, "its samples let go: nothing holds them");
  assert.equal(log.view.phase, "idle");
});

// ------------------------------------------------------------------------------------------------- pcm

function streamHub({ end = { ok: true, text: "streamed" }, whole = [] } = {}) {
  const log = { wholes: [], ends: 0 };
  return {
    log,
    hub: {
      takesPieces: async () => false,
      begin: async () => {},
      chunk: async () => {},
      end: async () => (log.ends++, typeof end === "function" ? end() : end),
      abort: () => {},
      whole: async (pcm) => {
        log.wholes.push(new Uint8Array(pcm));
        const next = whole.shift() ?? { ok: true, text: `whole ${pcm.length}` };
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
}

test("a streamed recording refused keeps every sample: sent whole again, then let go; cancelled, nothing is kept", async () => {
  const { PcmUpload } = await load("dictation/pcm");
  const pcm = new Uint8Array(40_000).map((_, i) => i % 251);
  const { hub, log } = streamHub({ end: { ok: false, error: "the provider answered 429" }, whole: [new Error("line dropped"), { ok: true, text: "kept words" }] });
  const up = new PcmUpload(hub, "rec-r", { pieceBytes: 16_000 });
  up.push(pcm);
  const first = await up.finish();
  assert.equal(first.ok, false);
  assert.equal(up.retained, true, "kept through the refusal");
  assert.equal(up.kept, pcm.length);
  await assert.rejects(up.retryWhole(), /line dropped/);
  assert.equal(up.retained, true, "kept through a throw");
  const again = await up.retryWhole();
  assert.equal(again.text, "kept words");
  assert.deepEqual(Buffer.from(log.wholes.at(-1)), Buffer.from(pcm), "every sample, whole");
  assert.equal(up.retained, false, "let go once written down");
  assert.deepEqual(await up.retryWhole(), { ok: true, text: "" }, "nothing left to send");

  const { hub: h2 } = streamHub({ end: { ok: false, error: "x" } });
  const up2 = new PcmUpload(h2, "rec-r2", { pieceBytes: 16_000 });
  up2.push(pcm);
  await up2.finish();
  up2.release();
  assert.equal(up2.retained, false, "released by hand");
  const { hub: h3 } = streamHub({ end: { ok: false, error: "x" } });
  const up3 = new PcmUpload(h3, "rec-r3", { pieceBytes: 16_000 });
  up3.push(pcm);
  up3.cancel();
  assert.equal(up3.retained, false);
});

// ------------------------------------------------------------------------------------------------- spliceDictated

test("spoken words land where the caret stood at Send, spaced as typed words are, chips kept whole", async () => {
  const M = await load("thread/composerModel");
  const chip = { ...M.attChip("up_1", "a.png", "image/png"), status: "pending" };
  const flat = (v) => M.flat(v);
  assert.deepEqual(M.spliceDictated([], null, "hello"), ["hello"]);
  assert.deepEqual(M.spliceDictated(["Typed"], null, "and spoken"), ["Typed and spoken"], "at the end, spaced");
  assert.deepEqual(M.spliceDictated(["Typed "], 6, "spoken"), ["Typed spoken"], "after a space: none added");
  assert.deepEqual(M.spliceDictated(["Fix the bug"], 0, "Please"), ["Please Fix the bug"], "at the start");
  assert.deepEqual(M.spliceDictated(["Fix bug"], 4, "the"), ["Fix the bug"], "mid-text, after a space: a space after it only");
  assert.deepEqual(M.spliceDictated(["Fixbug"], 3, "the"), ["Fix the bug"], "mid-word: spaced both sides");
  assert.deepEqual(M.spliceDictated(["see", chip], 3, "this"), ["see this ", chip], "before a chip");
  assert.deepEqual(M.spliceDictated(["see ", chip], 5, "this"), ["see ", chip, " this"], "after a chip at the end");
  assert.deepEqual(M.spliceDictated([chip, " done"], 1, "and"), [chip, " and done"], "after a chip, before words");
  assert.deepEqual(M.spliceDictated(["a"], 99, "b"), ["a b"], "a caret past the end: the end");
  assert.deepEqual(M.spliceDictated(["a"], 1, "   "), ["a"], "no words: nothing changes");
  // As `insertText` spaces words put in at the caret: the same characters either way.
  for (const [v, at, w] of [[["Hello world"], 5, "big"], [["x", chip, "y"], 2, "z"], [["end."], 4, "More"]]) {
    const out = flat(M.spliceDictated(v, at, w));
    const words = flat(v);
    assert.equal(out, words.slice(0, at) + M.spacedAt(words, { start: at, end: at }, w) + words.slice(at));
  }
});

// ------------------------------------------------------------------------------------------------- the outgoing store

const STUBS = {
  "../sync": "const lineTakesBytes = () => false, mayCrossRelay = () => false, isSlowRelay = () => false, send = () => ({ answer: Promise.resolve({ ok: true }) });",
  "../files/stream": "const directUpload = () => ({ origin: null, ticket: async () => null }), hubPipelinesUploads = () => false, relayFragment = () => 0;",
  "../attach/format": "const plainReason = (r, f) => (typeof r === 'string' && r ? r : f);",
  "../attach/transfer":
    "class UploadStopped extends Error { constructor(n) { super(`Stopped ${n}`); this.name = 'UploadStopped'; } } const DIRECT_UPLOAD_MIN = 1048576; const inTurn = (f) => f(); const pieceBytes = () => 1000; const uploadFile = (...a) => globalThis.__fakeUpload(...a);",
  "../shell/unsaved": "const holdReload = () => { globalThis.__holds = (globalThis.__holds ?? 0) + 1; return () => void globalThis.__holds--; };",
  "../shell/Announcer": "const announce = (t) => void (globalThis.__said ??= []).push(t);",
};

/** A dictation handle the test answers by hand: `answer(heard)` settles its attempt, as the hub would. */
function handles(dictationHandle) {
  const waiting = [];
  const make = () => {
    const attempt = () => new Promise((r) => waiting.push(r));
    const h = dictationHandle({ run: attempt, retry: attempt });
    return h;
  };
  // The newest waiting attempt answered (one cancelled earlier is never answered).
  return { make, answer: (heard) => waiting.pop()(heard), waiting };
}

test("a message sent while its words are written down waits on them in its lane, then goes signed with them in place", async () => {
  globalThis.__fakeUpload = (_s, file) => new Promise((ok) => (globalThis.__finishUpload = () => ok({ id: `att_${"FILE".padEnd(26, "0")}`, name: file.name, mime: file.type })));
  const [U, M, D] = await loadMany(["thread/uploadSend", "thread/composerModel", "dictation/session"], STUBS);
  const H = handles(D.dictationHandle);
  const sent = [];
  const told = [];
  // As the composer's dispatch: the words signed when spoken (`signedIf`), the dictation's words given already in place.
  const dispatch = (label, spoken) => async (text) => (sent.push({ label, text: spoken ? `${text}\n\n[dictated]` : text }), null);
  const base = { thread: "thr_D", key: "thr_D", placement: "bubble", how: "send", handles: [], cites: [], notes: [], refs: [], tagPicks: [], dictated: false, brief: null, about: null, carriesMore: false, tell: (w, f) => told.push([w, f]) };

  step("A: typed words, the caret mid-text, its dictation still going; B typed after it waits behind");
  const a = H.make();
  const A = U.sendWhenUploaded({ ...base, value: ["Fix bug please"], dictation: { handle: a, caret: 4 }, dispatch: dispatch("A", true) });
  const B = U.sendWhenUploaded({ ...base, value: ["second"], dispatch: dispatch("B", false) });
  await ticks();
  assert.equal(U.transcribing(A), true);
  assert.deepEqual(sent, [], "nothing goes while A is written down");
  assert.equal(B.phase(), "uploading");
  assert.equal(U.waitsBehind("thr_D"), true);
  assert.equal(U.editOutgoing(A.id), null, "Edit refused while it is written down");
  assert.equal(U.outgoing().length, 2);
  H.answer({ ok: true, text: "the", cleanup_warning: "cleanup failed" });
  await ticks(6);
  assert.deepEqual(sent.map((s) => s.label), ["A", "B"], "in the order sent");
  assert.equal(sent[0].text, "Fix the bug please\n\n[dictated]", "in place, signed");
  assert.deepEqual(told, [["Kept as spoken", false]]);
  assert.equal(U.outgoing().length, 0);
  assert.equal(globalThis.__holds, 0, "every hold let go");

  step("a dictation and an upload together: it goes once both are done");
  sent.length = 0;
  const up = new U.UploadHandle(new File([new Uint8Array(10)], "pic.png", { type: "image/png" }));
  const c = H.make();
  const C = U.sendWhenUploaded({ ...base, value: [{ ...M.attChip(up.id, "pic.png", "image/png"), status: "pending" }], handles: [up], dictation: { handle: c, caret: 1 }, dispatch: dispatch("C", true) });
  H.answer({ ok: true, text: "look at this" });
  await ticks();
  assert.deepEqual(sent, [], "the upload still going");
  assert.equal(U.spokenValue(C).length, 2, "its words shown already, beside the chip");
  globalThis.__finishUpload();
  await ticks(6);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^\[\[pill:att:att_FILE0+:pic\.png\]\] look at this\n\n\[dictated\]$/);

  step("nothing heard: held in error, no Retry; what was typed comes back on Edit, unsigned; what waited behind it waits");
  sent.length = 0;
  const n = H.make();
  const N = U.sendWhenUploaded({ ...base, value: ["typed part"], dictation: { handle: n, caret: null }, dispatch: dispatch("N", true) });
  const behind = U.sendWhenUploaded({ ...base, value: ["after"], dispatch: dispatch("after", false) });
  H.answer({ ok: true, text: "" });
  await ticks();
  assert.equal(N.phase(), "error");
  assert.equal(N.error(), "Nothing heard");
  assert.ok(globalThis.__said.includes("Not sent. Nothing heard"));
  assert.deepEqual(told.at(-1), ["Nothing heard", true]);
  U.retryOutgoing(N.id);
  assert.equal(N.phase(), "error", "Retry does nothing for nothing heard");
  assert.deepEqual(sent, [], "strict order: behind it waits");
  assert.equal(U.editOutgoing(N.id), "thr_D");
  const back = U.editBackFor("thr_D");
  assert.deepEqual(back.value, ["typed part"]);
  assert.equal(back.dictated, false);
  U.takeEditBack("thr_D");
  await ticks(6);
  assert.deepEqual(sent.map((s) => s.label), ["after"], "then what waited behind it goes");
  assert.equal(U.outgoing().includes(behind), false);

  step("refused by the provider: Retry writes it down again and sends; Cancel lets one go");
  sent.length = 0;
  const r = H.make();
  const R = U.sendWhenUploaded({ ...base, value: [], dictation: { handle: r, caret: null }, dispatch: dispatch("R", true) });
  H.answer({ ok: false, error: "the provider answered 429" });
  await ticks();
  assert.equal(R.error(), "The provider is busy. Try again.");
  U.retryOutgoing(R.id);
  assert.equal(R.phase(), "uploading");
  assert.equal(U.transcribing(R), true);
  H.answer({ ok: true, text: "second try" });
  await ticks(6);
  assert.deepEqual(sent, [{ label: "R", text: "second try\n\n[dictated]" }]);
  const x = H.make();
  const X = U.sendWhenUploaded({ ...base, value: ["gone"], dictation: { handle: x, caret: null }, dispatch: dispatch("X", true) });
  await ticks();
  const saidAt = globalThis.__said.length;
  const toldAt = told.length;
  U.cancelOutgoing(X.id);
  assert.equal(x.state(), "cancelled", "its dictation let go");
  // Step 4 P2-2: gone from the store before its dictation is stopped: never "Not sent. Dictation stopped", never a toast.
  await ticks();
  assert.deepEqual(globalThis.__said.slice(saidAt), ["Send cancelled"]);
  assert.deepEqual(told.slice(toldAt), [], "nothing told elsewhere");
  assert.equal(U.outgoing().length, 0);

  step("written down, then Edit: its words come back in place, spoken");
  const e = H.make();
  const blocker = new U.UploadHandle(new File([new Uint8Array(10)], "slow.png", { type: "image/png" }));
  const E = U.sendWhenUploaded({ ...base, key: "thr_E", thread: "thr_E", value: ["Hi ", { ...M.attChip(blocker.id, "slow.png", "image/png"), status: "pending" }], handles: [blocker], dictation: { handle: e, caret: 3 }, dispatch: dispatch("E", true) });
  H.answer({ ok: true, text: "there" });
  await ticks();
  assert.equal(U.editOutgoing(E.id), "thr_E");
  const eb = U.editBackFor("thr_E");
  assert.equal(typeof eb.value[0], "string");
  assert.equal(eb.value[0], "Hi there ");
  assert.equal(eb.dictated, true);
  assert.equal(eb.handles.length, 1, "its upload still going, handed back");
  U.takeEditBack("thr_E");
});

// ------------------------------------------------------------------------------------------------- Step 4

const INAPP_STUBS = {
  "../sync": "const read = async () => ({}), status = () => null, the = () => ({}), useRow = () => () => null, useRows = () => () => [];",
  "../assistant/data": "const act = (...a) => globalThis.__act(...a);",
  "../shell/Announcer": "const announce = (t) => void (globalThis.__said ??= []).push(t);",
  "../times": "const hm = () => '';",
};

test("Step 4 P1-1: the In-app chat's typed and spoken messages go one at a time, in the order sent", async () => {
  const sent = [];
  const answers = [];
  globalThis.__act = (cmd, args) => {
    if (cmd !== "channel.in_app_send") return Promise.resolve({ ok: true, output: {} });
    sent.push(args.text);
    return new Promise((r) => answers.push(() => r({ ok: true, output: { message_id: `inapp_${args.client_msg_id}`, at: 1 } })));
  };
  const [D, S] = await loadMany(["chat/inAppData", "dictation/session"], INAPP_STUBS);
  const H = handles(S.dictationHandle);
  const answer = async () => (answers.shift()(), await ticks());

  step("[A spoken, still written down; B typed] -> A then B, B only once A is answered");
  const a = H.make();
  D.sendInAppWhenTranscribed("In-app", "Book the table", [], null, a);
  const b = D.sendInApp("In-app", "B typed", [], null);
  await ticks();
  assert.deepEqual(sent, [], "B waits behind A, still being written down");
  H.answer({ ok: true, text: "for eight" });
  await ticks();
  assert.deepEqual(sent, ["Book the table for eight"], "A goes first; B waits for its answer");
  await answer();
  assert.deepEqual(sent, ["Book the table for eight", "B typed"]);
  await answer();
  assert.equal(await b, null, "B's sender told it went");

  step("[A done, B done in the same tick] -> serialized");
  sent.length = 0;
  const c = H.make();
  const d = H.make();
  D.sendInAppWhenTranscribed("In-app", "", [], null, c);
  D.sendInAppWhenTranscribed("In-app", "", [], null, d);
  // The newest answered first (d), then c, in one tick.
  H.answer({ ok: true, text: "second" });
  H.answer({ ok: true, text: "first" });
  await ticks();
  assert.deepEqual(sent, ["first"], "one in flight at a time, the older first");
  await answer();
  assert.deepEqual(sent, ["first", "second"]);
  await answer();

  step("a spoken one that failed steps aside: what was typed after it goes; Try again joins the end");
  sent.length = 0;
  const e = H.make();
  D.sendInAppWhenTranscribed("In-app", "kept", [], null, e);
  const after = D.sendInApp("In-app", "after", [], null);
  H.answer({ ok: false, error: "the provider answered 429" });
  await ticks();
  assert.deepEqual(sent, ["after"], "never held back by the failure");
  await answer();
  assert.equal(await after, null);

  step("reset lets every line go: recordings cancelled");
  const g = H.make();
  D.sendInAppWhenTranscribed("In-app", "", [], null, g);
  D.resetInApp();
  assert.equal(g.state(), "cancelled");
  assert.equal(e.state(), "cancelled", "the failed one too");
});

test("Step 4 P2-1, M1, M2, M5: a secret asked for holds the spoken send; a refused instant send is never felt; Enter's repeats are nothing", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const composer = src("thread/Composer.tsx");
  // P2-1 (a): the bar's Send waits while a secret is asked for; a take is refused, so the words land in the field first.
  assert.match(composer, /sendDisabled=\{hubUpdating\(\) \|\| !!editing\(\) \|\| !!openSecretAsk\(\)\}/);
  assert.match(composer, /if \(take && \(editing\(\) \|\| openSecretAsk\(\)\)\) return false;/);
  // P2-1 (b): a secret asked for since Send holds words that look like one, read live at the send.
  assert.match(composer, /if \(dictation && looksSecret\(withoutVaultChips\(expandInlinePastes\(text, pasted\)\.text\)\) && untrack\(m\.asks\)\.some\(\(a\) => str\(a\.thread\) === thread && hasOpenSecret\(a\)\)\) return Promise\.resolve\(HELD_AS_SECRET\);/);
  const UploadSend = src("thread/UploadSend.tsx");
  assert.match(UploadSend, /if \(!failed\(\) \|\| props\.item\.error\(\) === HELD_AS_SECRET\) return false;/, "held: Edit and Cancel, no Retry");
  assert.match(UploadSend, /return !d \|\| d\.state\(\) === "done" \|\| d\.active\(\) \|\| d\.canRetry\(\);/, "M4");
  // M1: felt as sent only once it is.
  assert.match(composer, /onInstantSend=\{\(\) => submit\("send", \(\) => stopAndDetach\(mic\)\) === true\}/);
  const bar = src("dictation/VoiceComposerBar.tsx");
  assert.match(bar, /if \(props\.onInstantSend\(\) !== false\) hapticNotify\("success"\);/);
  assert.match(src("chat/InAppChat.tsx"), /const sendSpoken = \(instant: boolean\): boolean => \{\s*if \(!mayGo\(\)\) return false;/);
  // M2: Enter held down repeats nothing.
  assert.ok(bar.indexOf("if (e.repeat)") > 0 && bar.indexOf("if (e.repeat)") < bar.indexOf("(e.metaKey || e.ctrlKey) && props.onInstantSend"));
  // M5: where the member is, by the drafts shown now, never one composer's own `mounted`.
  assert.match(composer, /const here = \(\) => draftShown\(key\);/);
  assert.match(composer, /shownDrafts\.set\(key, \(shownDrafts\.get\(key\) \?\? 0\) \+ 1\);/);
});
