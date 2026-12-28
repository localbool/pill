// An account Google wants verified, in a real headless Chrome against a real hub: the thread's own notice in Google's
// words (Thread.tsx .tfail), and the card over the composer (VerificationCard.tsx) from Complete verification to
// Reconnect to Retry, with its address and without, dismissed, and on a hub that does not offer it. The sign-in as it
// waits, asks for its address, finishes and is turned away. Retry sends the message that opened the failed turn, once,
// and is not there for a turn someone else opened nor while the hub holds that message to run it itself. A thread with no
// composer has its way out in the notice, but for a pool's account. At 1440 with a mouse, 834 and 390 with a finger, Dark
// and Light: nothing wider than the screen, every control under a finger 44px, pills with no line round them, the title
// and Dismiss on one line, no console errors. With PILL_SHOTS=<folder> each step is pictured there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const J = JSON.stringify;
const SHOTS = process.env.PILL_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const CARD = ".th-foot .th-verify";
const LINK = "https://accounts.google.com/v3/signin/continue?plt=one-time";
const WHY = "Your current account is not eligible for Antigravity. Verify your account to continue. Alternatively, try signing in with another personal Google account.";
const ERROR = `Verify your account to continue.\n\nVerify your account: https://accounts.google.com/v3/signin/continue\n\nReason: ${WHY}\n\nstderr: google3.ccpa_connection.onboard.IneligibleUserError: User is ineligible for free-tier. Reason: ${WHY}. Verification URL: https://accounts.google.com/v3/signin/continue\nCleared credential file at PosixPath('/home/a/acp_token.json')`;

/** Pieces laid into a thread's window in the page, as a node's (as turn-failure-ui.test.mjs does). */
const INJECT = `(() => {
  const p = __pill.the();
  const inject = (window.__inject = {}), watchers = (window.__watchers = {});
  const add = (w) => (w && inject[w.thread] ? { ...w, pieces: [...w.pieces, ...inject[w.thread]] } : w);
  const thread = p.thread.bind(p); p.thread = (t) => add(thread(t));
  const watchThread = p.watchThread.bind(p);
  p.watchThread = (t, fn, l) => {
    const again = () => { const w = thread(t); if (w) fn(add(w)); };
    (watchers[t] ??= new Set()).add(again);
    const w = watchThread(t, (x) => fn(add(x)), l);
    const stop = w.stop;
    w.stop = () => { watchers[t]?.delete(again); stop(); };
    return w;
  };
  // Rows said otherwise than the hub's, for what a real one only says after a turn of a real harness's.
  const rows = {}, asked = new Set();
  const lay = (kind, key, r) => (r && rows[kind + ':' + key] ? { ...r, ...rows[kind + ':' + key] } : r);
  const row = p.row.bind(p), watchRow = p.watchRow.bind(p);
  p.row = (kind, key) => lay(kind, key, row(kind, key));
  p.watchRow = (kind, key, fn) => {
    const again = () => { const r = row(kind, key); if (r) fn(lay(kind, key, r)); };
    asked.add(again);
    const stop = watchRow(kind, key, (r) => fn(lay(kind, key, r)));
    return () => { asked.delete(again); stop(); };
  };
  window.__lay = (kind, key, more) => { rows[kind + ':' + key] = more; for (const f of asked) f(); return true; };
  window.__poke = (t) => { for (const f of watchers[t] ?? []) f(); return true; };
  // Links are looked at, never followed.
  window.__opened = [];
  document.addEventListener('click', (e) => { const a = e.target.closest?.('a[target=_blank]'); if (a) { e.preventDefault(); window.__opened.push(a.href); } });
  return true;
})()`;

/** What the card shows, and what is wrong with how it is drawn. */
const FACTS = `(() => {
  const card = document.querySelector(${J(CARD)});
  if (!card) return null;
  const vw = document.documentElement.clientWidth, coarse = matchMedia('(pointer: coarse)').matches, bad = [];
  if (document.documentElement.scrollWidth > vw + 1) bad.push('the page scrolls sideways');
  const title = card.querySelector('b'), shut = card.querySelector('.th-verify-x'), middle = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  if (coarse && Math.abs(middle(title) - middle(shut)) > 1) bad.push('Dismiss is off the title line: ' + middle(title) + ' ' + middle(shut));
  const acts = card.querySelector('.th-verify-a'), shown = getComputedStyle(acts).display !== 'none';
  if (shown !== !!acts.querySelector('a, button')) bad.push('its actions take ' + (shown ? 'room with none there' : 'none'));
  const comp = document.querySelector('.cmp form.comp')?.getBoundingClientRect(), box = card.getBoundingClientRect();
  if (comp && (Math.abs(comp.left - box.left) > 1 || Math.abs(comp.right - box.right) > 1)) bad.push('not on the composer\\'s edges: ' + [box.left, box.right, comp.left, comp.right].map(Math.round));
  for (const el of [card, ...card.querySelectorAll('*')]) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (!r.width || el.closest('svg')) continue;
    if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(el.className + ' out of the card');
    if (parseFloat(s.borderTopWidth) > 0 && !/, 0\\)$|transparent/.test(s.borderTopColor)) bad.push(el.className + ' has a line round it');
    if (s.boxShadow !== 'none') bad.push(el.className + ' has a shadow');
    if (el.matches('a, button')) {
      if (coarse && (r.height < 43.5 || r.width < 43.5)) bad.push(el.textContent + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
      if (parseFloat(s.borderTopLeftRadius) < r.height / 2 - 1) bad.push(el.textContent + ' is no pill');
    }
  }
  return {
    step: card.dataset.step, role: card.getAttribute('role'), label: card.getAttribute('aria-label'), alerts: card.querySelectorAll('[role=alert]').length,
    title: title.textContent, line: card.querySelector('p').textContent, fault: card.querySelector('p').hasAttribute('data-bad'),
    actions: [...card.querySelectorAll('.th-verify-a a, .th-verify-a button')].map((e) => (e.matches('.pri') ? '*' : '') + e.textContent.trim()),
    bad,
  };
})()`;

async function withFeatures(features, run) {
  const was = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ ...JSON.parse(was || "{}"), PILL_HUB_FEATURES: features });
  try {
    return await run();
  } finally {
    if (was === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = was;
  }
}

const MEMBER = { kind: "member", member: "mem" };

/**
 * A discussion whose last turn failed on it, opened. `by`: who wrote the message that opened that turn. `before`: the
 * member wrote before it and was answered. `row`: what the thread's row says besides.
 */
async function failedThread(app, title, { by = MEMBER, before = false, row = null } = {}) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const id = made.output.row.id;
  const at = Date.now() - 60_000;
  if (row) await app.run(`window.__lay('thread', ${J(id)}, ${J(row)})`);
  const pieces = [
    ...(before
      ? [
          { seq: 800001, at: at - 9_000, block: 800001, entry: { kind: "message", text: "Draft the brief", from: MEMBER, mentions: [] } },
          { seq: 800002, at: at - 8_999, block: 800002, turn: { mark: "started", harness: "antigravity", model: "gemini-4-neon-high" } },
          { seq: 800003, at: at - 8_000, block: 800003, turn: { mark: "ended", outcome: "completed", how: "completed" } },
        ]
      : []),
    { seq: 900001, at, block: 900001, entry: { kind: "message", text: "Plan the launch", from: by, mentions: [] } },
    { seq: 900002, at: at + 1, block: 900002, turn: { mark: "started", harness: "antigravity", model: "gemini-4-neon-high" } },
    { seq: 900003, at: at + 2, block: 900003, turn: { mark: "ended", outcome: "failed", how: "failed", error: ERROR } },
  ];
  await app.run(`(window.__inject[${J(id)}] = ${J(pieces)}, true)`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`document.querySelectorAll('.tfail').length === 1`, 20_000);
  return id;
}

const hears = (app, id, more = {}) => app.run(`(() => { for (const fn of __pill.the().verificationListeners) fn(${J({ thread: id, harness: "antigravity", reason: WHY, verification_url: LINK, credentials_cleared: true, expires_at: Date.now() + 15 * 60_000, ...more })}); return true; })()`);
const over = (app, id) => app.run(`(() => { for (const fn of __pill.the().verificationClearedListeners) fn(${J(id)}); return true; })()`);
/** The hub's word of the sign-in's catchers (`oauth_capture`), as its machines would have it said. */
const capture = (app, state) => app.run(`(() => { const p = __pill.the(), account = (p.list({ kind: "account" }) ?? []).map((k) => p.row("account", k)).find((a) => a?.provider === "google-antigravity").name; for (const fn of p.captureListeners) fn({ account, state: ${J(state)} }); return true; })()`);
/** Commands noted as they are sent; a finish is held until `__finish` says how it went. */
const NOTE_SENDS = `(() => {
  if (window.__sent) return true;
  const p = __pill.the(), send = p.send.bind(p);
  window.__sent = [];
  p.send = (n, a, o) => {
    if (n === 'account.finish_sign_in') return { id: 'held', answer: new Promise((done) => (window.__finish = done)) };
    if (n.startsWith('thread.send')) window.__sent.push([n, a.thread, a.text]);
    return send(n, a, o);
  };
  return true;
})()`;
/** Every colour and place where it ends up: nothing with an end still on its way, two frames running. */
async function still(app) {
  const MOVING = `document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => (a.transitionProperty ?? a.animationName ?? a.id) + ' on ' + a.effect.target?.className)`;
  const frames = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";
  for (let calm = 0; calm < 2; calm++) {
    await app.run(frames);
    await app.until(`!${MOVING}.length`, 10_000).catch(async () => assert.fail(`never still: ${J(await app.run(MOVING))}`));
  }
}
const press = (app, words) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${CARD} a, ${CARD} button`)})].find((e) => (e.getAttribute('aria-label') ?? e.textContent.trim()) === ${J(words)}); if (!b) return false; b.click(); return true; })()`).then((ok) => assert.ok(ok, `nothing to press: ${words}`));

for (const [width, height, finger] of [[1440, 900, false], [834, 1194, true], [390, 844, true]]) {
  test(`an account to verify at ${width}: verified, reconnected and sent again, Dark and Light`, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const app = await withFeatures("antigravity_verification,oauth_loopback_capture", () => openApp({ width, height, hover: !finger, signal: t.signal }));
    try {
      if (finger) {
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      }
      await app.listen();
      await app.run(INJECT);
      await app.run(NOTE_SENDS);
      const both = async (name, look) => {
        for (const mode of ["ink", "paper"]) {
          await app.run(`(document.querySelector('.pd')?.setAttribute('data-mode', ${J(mode)}), document.documentElement.setAttribute('data-mode', ${J(mode)}), true)`);
          await still(app);
          await look(mode);
          if (SHOTS) await app.shot(`${SHOTS}/verification-${name}-${width}-${mode === "ink" ? "dark" : "light"}.png`);
        }
      };
      const step = async (name, want) => {
        await app.until(`(() => { const f = ${FACTS}; return f?.step === ${J(want.step)} && f.title === ${J(want.title)} && f.line === ${J(want.line)}; })()`, 20_000).catch(async () => assert.fail(`${name}: ${J(await app.run(FACTS))}`));
        await both(name, async (mode) => assert.deepEqual(await app.run(FACTS), { role: "region", label: "Antigravity verification", alerts: 0, fault: false, bad: [], ...want }, `${name} ${mode}`));
      };

      const id = await failedThread(app, "Plan the launch");
      const notice = await app.run(`({ head: document.querySelector('.tfail-b>b').textContent, reason: document.querySelector('.tfail-b>p').textContent, acts: document.querySelectorAll('.tfail-a').length })`);
      assert.deepEqual(notice, { head: "Verification required", reason: WHY, acts: 0 }, "the notice says why, and the card has the way out");

      await step("lapsed", { step: "lapsed", title: "Reconnect to continue", line: "", actions: ["*Reconnect", "Open Antigravity"] });
      await hears(app, id);
      await step("verify", { step: "verify", title: "Verify with Google, then reconnect", line: "", actions: ["*Complete verification", "Reconnect"] });
      await press(app, "Complete verification");
      assert.deepEqual(await app.run("window.__opened"), [LINK], "its address, whole");
      await step("return", { step: "return", title: "Reconnect once you've verified", line: "", actions: ["*Reconnect", "Verify again"] });

      // The hub's account is signed in from here: its page to open, on the thread's own screen.
      await press(app, "Reconnect Antigravity");
      await app.until(`(() => { const a = document.querySelector(${J(`${CARD} a.pri`)}); return a?.textContent.trim() === 'Open Google sign-in' && a.href.startsWith('https://accounts.google.com/'); })()`, 20_000)
        .catch(async () => assert.fail(`no page to sign in at: ${J(await app.run(FACTS))}`));
      assert.equal(await app.run("location.hash.includes('/settings')"), false, "it stays on the thread");
      // Whether its return is caught is the machine's to say (oauth-capture.test.mjs): the card is right either way.
      await app.until(`(() => { const f = ${FACTS}; return f.line === 'Waiting for sign-in' || f.actions.includes('Finish in Settings'); })()`, 30_000)
        .catch(async () => assert.fail(`neither listening nor sent to Settings: ${J(await app.run(FACTS))}`));
      const { line, actions } = await app.run(FACTS);
      assert.match(line, /^(Waiting for sign-in|Sign in, then finish in Settings)$/);
      assert.deepEqual(actions, ["*Open Google sign-in", ...(line === "Waiting for sign-in" ? [] : ["Finish in Settings"])]);
      // Each way it can stand, on the hub's word.
      const signin = { step: "signin", title: "Reconnecting Antigravity" };
      await capture(app, "listening");
      await step("signin-waiting", { ...signin, line: "Waiting for sign-in", actions: ["*Open Google sign-in"] });
      await capture(app, "none");
      await step("signin-by-hand", { ...signin, line: "Sign in, then finish in Settings", actions: ["*Open Google sign-in", "Finish in Settings"] });
      await capture(app, "caught");
      await step("signin-finishing", { ...signin, line: "Signing in", actions: [] });
      await app.run(`(window.__finish({ id: 'held', ok: false, reason: 'the sign-in was refused (access_denied)' }), true)`);
      await step("signin-ended", { step: "signin", title: "Antigravity not reconnected", line: "Sign-in cancelled", fault: true, actions: ["*Try again"] });

      await over(app, id);
      await step("retry", { step: "retry", title: "Antigravity reconnected", line: "", actions: ["*Retry"] });
      await press(app, "Retry");
      await app.until(`!document.querySelector(${J(CARD)})`, 20_000);
      assert.deepEqual(await app.run("window.__sent"), [["thread.send", id, "Plan the launch"]], "the message that failed, once");

      // The way to Retry from a failed turn: its sign-in begun here, then said to be done.
      const reconnects = async (thread) => {
        await hears(app, thread);
        await app.until(`${FACTS}?.step === 'verify'`, 20_000).catch(async () => assert.fail(`no card: ${J(await app.run(FACTS))}`));
        await press(app, "Reconnect Antigravity");
        await app.until(`${FACTS}?.step === 'signin'`, 20_000);
        await over(app, thread);
      };
      const nothing = { step: "retry", title: "Antigravity reconnected", line: "", actions: [] };
      // Its harness never read the message: the hub put it back, and runs it itself now. Sent from here too, both would run.
      const waits = await failedThread(app, "Put back", { row: { queued: [{ id: "failed-01JQ7Z9X8Y6W5V4T3S2R1Q0P9N", text: "Plan the launch", by: MEMBER, at: Date.now() - 50_000 }], last_turn: { how: "failed", at: Date.now() - 40_000 } } });
      await reconnects(waits);
      await step("retry-held", nothing);
      // Opened by another agent or by the hub: the member's last message was answered before it.
      for (const [name, by] of [["retry-agent", { kind: "thread", thread: "thr_01JQ7Z9X8Y6W5V4T3S2R1Q0P9N" }], ["retry-hub", { kind: "hub" }]]) {
        const theirs = await failedThread(app, name, { by, before: true });
        await reconnects(theirs);
        await step(name, nothing);
      }
      // The member's own, after one that was answered: this one, and once.
      const mine = await failedThread(app, "Asked twice", { before: true });
      await reconnects(mine);
      await app.until(`${FACTS}?.step === 'retry'`, 20_000);
      await press(app, "Retry");
      await app.until(`!document.querySelector(${J(CARD)})`, 20_000);
      assert.deepEqual(await app.run("window.__sent"), [["thread.send", id, "Plan the launch"], ["thread.send", mine, "Plan the launch"]], "and nothing for the others");

      // A thread with no composer: the way out is in its notice.
      const read = await failedThread(app, "Read only", { row: { origin: { kind: "routine", routine: "rtn_01JQ7Z9X8Y6W5V4T3S2R1Q0P9N" } } });
      await hears(app, read);
      const NOTICE = `(() => {
        const all = [...document.querySelectorAll('.tfail-a a, .tfail-a button')], coarse = matchMedia('(pointer: coarse)').matches;
        return { card: !!document.querySelector(${J(CARD)}), says: all.map((e) => (e.matches('.pri') ? '*' : '') + e.textContent.trim()), name: all.at(-1)?.getAttribute('aria-label') ?? null, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, small: all.filter((e) => coarse && e.getBoundingClientRect().height < 43.5).length, lined: all.filter((e) => getComputedStyle(e).textDecorationLine !== 'none').length };
      })()`;
      await app.until(`document.querySelectorAll('.tfail-a a').length === 1`, 20_000).catch(async () => assert.fail(`no way out: ${J(await app.run(NOTICE))}`));
      await both("notice", async (mode) => assert.deepEqual(await app.run(NOTICE), { card: false, says: ["*Complete verification", "Open settings"], name: "Open Antigravity settings", wide: false, small: 0, lined: 0 }, mode));
      // On a pool's account neither is theirs to do, there or over a composer.
      const workspace = await app.run(`__pill.the().list({ kind: "workspace" })[0]`);
      await app.run(`window.__lay('workspace', ${J(workspace)}, { routing: { harnesses: { antigravity: { mode: 'pill_router' } } } })`);
      await app.until(`!document.querySelector('.tfail-a')`, 5_000).catch(async () => assert.fail(`offered on a pool's: ${J(await app.run(NOTICE))}`));
      const pooled = await failedThread(app, "On a pool's");
      await hears(app, pooled);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(await app.run(`!!document.querySelector(${J(CARD)})`), false);
      await app.run(`window.__lay('workspace', ${J(workspace)}, {})`);
      await app.until(`${FACTS}?.step === 'verify'`, 20_000);

      // Put away for that turn alone.
      const other = await failedThread(app, "Another");
      await hears(app, other);
      await app.until(`${FACTS}?.step === 'verify'`, 20_000);
      await press(app, "Dismiss");
      await app.until(`!document.querySelector(${J(CARD)})`, 5_000);
      assert.equal(await app.run("document.querySelectorAll('.tfail').length"), 1, "the notice stays");

      const errors = app.said.filter((s) => s.level === "error");
      assert.deepEqual(errors, [], `no console errors: ${J(errors)}`);
    } finally {
      await app.close();
    }
  });
}

test("Reconnect where nothing catches the sign-in, and with no account: Settings goes on with it", async (t) => {
  const { openApp } = await import("./browser.mjs");
  const app = await withFeatures("antigravity_verification,-oauth_loopback_capture", () => openApp({ signal: t.signal }));
  try {
    await app.run(INJECT);
    const id = await failedThread(app, "Plan the launch");
    await hears(app, id);
    await app.until(`${FACTS}?.step === 'verify'`, 20_000);
    await press(app, "Complete verification");
    const back = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`${FACTS}?.step === 'return'`, 20_000).catch(async () => assert.fail(`on the way back: ${J(await app.run(FACTS))}`));
    };
    const NAMES = `(() => { const p = __pill.the(); return (p.list({ kind: "account" }) ?? []).map((k) => p.row("account", k)).filter((a) => a?.provider === "google-antigravity").map((a) => a.name); })()`;
    const names = await app.run(NAMES);
    assert.equal(names.length, 1, J(names));
    await press(app, "Reconnect Antigravity");
    await app.until(`decodeURIComponent(location.hash) === ${J(`#/settings/models/provider/${names[0]}`)}`, 20_000).catch(async () => assert.fail(`at ${await app.run("location.hash")}`));
    await back();

    const gone = await app.run(`__pill.the().send("account.remove", { account: ${J(names[0])} }).answer`);
    assert.equal(gone.ok, true, J(gone));
    await app.until(`${NAMES}.length === 0`, 20_000);
    await press(app, "Reconnect Antigravity");
    await app.until("location.hash.startsWith('#/settings/models/antigravity')", 20_000).catch(async () => assert.fail(`at ${await app.run("location.hash")}`));
    await back();
  } finally {
    await app.close();
  }
});

test("a hub that does not offer the card has the notice alone", async (t) => {
  const { openApp } = await import("./browser.mjs");
  const app = await withFeatures("-antigravity_verification", () => openApp({ signal: t.signal }));
  try {
    await app.run(INJECT);
    const id = await failedThread(app, "Plan the launch");
    await hears(app, id);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(await app.run(`({ head: document.querySelector('.tfail-b>b').textContent, card: !!document.querySelector(${J(CARD)}), acts: document.querySelectorAll('.tfail-a').length })`), { head: "Verification required", card: false, acts: 0 });
  } finally {
    await app.close();
  }
});
