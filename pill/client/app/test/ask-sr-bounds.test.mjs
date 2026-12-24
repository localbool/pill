// An ask's hidden screen-reader words (`.sr`, `.u-sr`) stay inside the box that holds them: its card in a thread
// (`article.ask`) and its own screen (`.main.akv`). The boards' `.sr` is held at the start edge of the box that places
// it (`.bd .sr{inset-inline-start:0}`, itm_01MAD6GRTMFQCXKPPY37XC44KN, so the Inbox never scrolls sideways): with no
// positioned box of the ask's own, that edge was the pane's or the app's, past the card's start (a legend, a caption,
// a heading's hidden words measured outside it). Both boxes now place them (`position:relative`, design/app.css), and
// nothing else moves for it: every other box in them is measured with the rule on and off, and must stand still.
//
// Headless Chrome against a real hub (demo/run.mjs): the desktop at 1440x900 (left to right and right to left), an iPad
// at 834x1194 and a phone at 390x844 and 844x390 under a finger. Every open ask is opened on its own screen and in its
// thread. The desktop's run must also show the bug it guards, else it measured nothing: the parts of an ask now place
// their own words too (test/asks-sr-in-card.test.mjs), so with the rule off none of those gets out, and a hidden word is
// put in each box itself for it (`PROBE`).
//
// Two more screens are drawn in `.main.akv`: a notice's (asks/NoticeView.tsx) and an access request's (settings/
// integrations/AccessRequestCard.tsx). Both are held to the same, and never run sideways. A screen may hold few hidden
// words of its own, or none, so one of each class is put in it too: the rule is what holds whatever comes there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { cmd, seedDeliverables } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const skip = process.env.CHROME ? false : "CHROME is not set (a headless Chrome and a release pill-hub run the app)";

const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const CASES = [
  { name: "desktop", width: 1440, height: 900, touch: false, dirs: ["ltr", "rtl"] },
  { name: "ipad", width: 834, height: 1194, touch: true, dirs: ["ltr"] },
  { name: "phone", width: 390, height: 844, touch: true, dirs: ["ltr", "rtl"] },
  { name: "landscape", width: 844, height: 390, touch: true, dirs: ["ltr"] },
];

/** What is drawn for a screen reader alone, a file's own among them (`.dlv-vh`, deliverables.css). */
const HIDDEN = ".sr, .u-sr, .dlv-vh";

/** The rule under test, undone: the boxes as they were before it. */
const OFF = ".bd article.ask.ask,.bd .main.akv{position:static!important}";

/**
 * Inside every box `scope` finds: the hidden words that stand outside it, and every other box's place with the rule on
 * and with it off (what moved: none may). Also what stood outside with it off (the bug, as it was).
 */
const MEASURE = (scope) => `(() => {
  const boxes = [...document.querySelectorAll(${J(scope)})];
  const HID = ${J(HIDDEN)};
  const name = (e) => e.tagName + '.' + String(e.className?.baseVal ?? e.className).trim().replace(/\\s+/g, '.');
  const outside = () => {
    const out = [];
    let n = 0;
    for (const c of boxes) {
      const r = c.getBoundingClientRect();
      for (const e of c.querySelectorAll(HID)) {
        n++;
        const b = e.getBoundingClientRect();
        if (b.width && (b.left < r.left - 0.5 || b.right > r.right + 0.5)) out.push(name(e) + ' ' + Math.round(b.left - r.left) + '/' + Math.round(r.right - b.right));
      }
    }
    return { out, n };
  };
  const places = () => boxes.map((c) => [...c.querySelectorAll('*')].map((e) => {
    if (e.closest(HID)) return null;
    const b = e.getBoundingClientRect();
    return [b.left, b.top, b.width, b.height];
  }));
  const on = places();
  const now = outside();
  const st = document.createElement('style');
  st.textContent = ${J(OFF)};
  document.head.append(st);
  const off = places();
  const before = outside();
  st.remove();
  const moved = [];
  boxes.forEach((c, i) => {
    const els = [...c.querySelectorAll('*')];
    on[i].forEach((a, j) => {
      const b = off[i][j];
      if (!a || !b) return;
      if (a.some((v, k) => Math.abs(v - b[k]) > 0.5)) moved.push(name(els[j]) + ' ' + JSON.stringify({ on: a.map(Math.round), off: b.map(Math.round) }));
    });
  });
  return { boxes: boxes.length, hidden: now.n, outside: now.out, outsideBefore: before.out.length, moved: moved.slice(0, 8), movedCount: moved.length };
})()`;

/** One hidden word of each class put at the end of every box `scope` finds. How many the boxes had of their own. */
const PROBE = (scope) => `(() => {
  const boxes = [...document.querySelectorAll(${J(scope)})];
  const own = boxes.reduce((n, b) => n + b.querySelectorAll(${J(HIDDEN)}).length, 0);
  for (const b of boxes) for (const c of ['sr', 'u-sr']) { const e = document.createElement('span'); e.className = c; e.dataset.probe = c; e.textContent = 'Hidden words that would run on past the edge'; (b.querySelector('.akv-a') ?? b).append(e); }
  return own;
})()`;
const UNPROBE = `(document.querySelectorAll('[data-probe]').forEach((e) => e.remove()), true)`;

for (const c of CASES) {
  test(`an ask's hidden words stay in its card and its screen at ${c.name} (${c.width}x${c.height}, ${c.touch ? "a finger" : "a mouse"}), ${c.dirs.join(" and ")}; nothing else moves`, { skip, timeout: 600_000 }, async (t) => {
    const app = await openApp({ width: c.width, height: c.height, hover: !c.touch, signal: t.signal });
    const seen = [];
    // The boxes as they are, then with a hidden word of the test's own in each: how many of those got out, on and off.
    const measured = async (tag, scope) => {
      const m = await app.run(MEASURE(scope));
      await app.run(PROBE(scope));
      const p = await app.run(MEASURE(scope));
      await app.run(UNPROBE);
      seen.push({ tag, ...m, probe: { outside: p.outside, outsideBefore: p.outsideBefore } });
    };
    try {
      if (c.touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: FINGER });
      }
      await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
      const asks = rows(app.hub, "ask").filter((a) => a.state === "open" && a.thread);
      assert.ok(asks.length >= 3, `the demo's open asks: ${asks.length}`);
      for (const dir of c.dirs) {
        await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
        for (const a of asks) {
          const tag = `${c.name} ${dir} ${a.title}`;
          // Its own screen.
          await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(a.id)} } })`);
          const own = await app.until(`!!document.querySelector('.main.akv[data-ask=${J(a.id)}] h1')`, 15_000).then(() => true, () => false);
          if (own) {
            await sleep(250);
            await measured(`${tag} (screen)`, `.main.akv[data-ask="${a.id}"]`);
          }
          // Its card in its thread.
          await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(a.thread)} } })`);
          const card = await app.until(`!!document.querySelector('.th article.ask')`, 15_000).then(() => true, () => false);
          if (card) {
            await sleep(250);
            await measured(`${tag} (thread)`, ".th article.ask");
          }
        }
      }
      await app.run(`(document.documentElement.dir = 'ltr', true)`);
    } finally {
      console.log(`ASK_SR_BOUNDS ${J({ case: c.name, seen: seen.map((s) => ({ tag: s.tag, boxes: s.boxes, hidden: s.hidden, outside: s.outside.length, outsideBefore: s.outsideBefore, moved: s.movedCount, probe: [s.probe.outside.length, s.probe.outsideBefore] })) })}`);
      await app.close();
    }
    assert.ok(seen.some((s) => s.tag.endsWith("(screen)") && s.boxes) && seen.some((s) => s.tag.endsWith("(thread)") && s.boxes), `asks measured on their screens and in threads: ${J(seen.map((s) => s.tag))}`);
    assert.ok(seen.reduce((n, s) => n + s.hidden, 0) > 0, "hidden words measured");
    for (const s of seen) {
      assert.deepEqual(s.outside, [], `${s.tag}: every hidden word inside its box`);
      assert.deepEqual(s.moved, [], `${s.tag}: nothing else moved for the rule (${s.movedCount})`);
      assert.deepEqual(s.probe.outside, [], `${s.tag}: a hidden word put in the box itself stays inside it`);
    }
    // The bug this guards, as it was (the desktop's, where every report came from): with the boxes unplaced, a hidden word
    // stood outside, on the asks' own screens and in threads (else nothing was tested).
    if (c.name === "desktop") for (const where of ["(screen)", "(thread)"]) assert.ok(seen.some((s) => s.tag.endsWith(where) && s.probe.outsideBefore > 0), `the unplaced boxes let a hidden word out ${where}: ${J(seen.map((s) => [s.tag, s.probe.outsideBefore]))}`);
  });
}

/** How far the screen, and the page, run sideways past their own width (0: neither does). */
const SIDEWAYS = (scope) => `(() => { const m = document.querySelector(${J(scope)}), d = document.scrollingElement; return { screen: m.scrollWidth - m.clientWidth, page: d.scrollWidth - d.clientWidth }; })()`;

/** Two notices (one that delivers a file, one of words alone) and a thread's open request for GitHub. */
async function seedScreens(app) {
  const hub = app.hub;
  const file = seedDeliverables(hub);
  assert.ok(file.notice, "a notice that delivers a file");
  const text = "The board pack is ready\n\n| Line | Amount |\n| --- | --- |\n| Venue | 1,200 |\n\nEvery line is reconciled against the ledger.";
  cmd(hub, "notice.post", { text, key: "sr-bounds-words", project: file.project, thread: file.thread }, file.thread);
  const words = rows(hub, "notice").find((n) => n.text === text)?.id;
  assert.ok(words, "a notice of words alone");
  const studio = rows(hub, "node").find((n) => !n.revoked && !n.sandbox);
  cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
  cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard" });
  const signed = signInSeeded(HUB, hub);
  assert.deepEqual(signed.refused, [], "GitHub signed in");
  // Asked for by a thread's own agent, through the hub's tool (demo/run.mjs, "show me integrations"): no seat but a
  // thread's may raise one. A thread of its own, so its turn starts at once.
  const made = cmd(hub, "thread.create", { project: file.project, title: "Checkout errors", harness: "claude-code" });
  const asker = made?.result?.output?.row?.id ?? made?.output?.row?.id ?? made?.result?.row?.id ?? made?.row?.id;
  assert.ok(asker, "a thread to ask from");
  cmd(hub, "thread.send", { thread: asker, text: "show me integrations" });
  let request = null;
  for (let i = 0; i < 120 && !request; i++) {
    await sleep(500);
    request = rows(hub, "integration_access_request").find((x) => x.thread === asker)?.id ?? null;
  }
  assert.ok(request, "an open access request");
  return [
    { name: "notice, a file", screen: { kind: "needs", notice: file.notice }, scope: `.main.akv[data-notice="${file.notice}"]`, ready: "section.dlv" },
    { name: "notice, words", screen: { kind: "needs", notice: words }, scope: `.main.akv[data-notice="${words}"]`, ready: ".akn-words table" },
    { name: "access request", screen: { kind: "needs", ask: request }, scope: `.main.akv.um-int-rqp[data-ask="${request}"]`, ready: ".um-int-picks" },
  ];
}

for (const c of CASES) {
  test(`a notice's and an access request's hidden words stay in their screens at ${c.name} (${c.width}x${c.height}, ${c.touch ? "a finger" : "a mouse"}), ${c.dirs.join(" and ")}; neither runs sideways`, { skip, timeout: 300_000 }, async (t) => {
    const app = await openApp({ width: c.width, height: c.height, hover: !c.touch, signal: t.signal });
    const seen = [];
    try {
      if (c.touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: FINGER });
      }
      await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
      const screens = await seedScreens(app);
      for (const dir of c.dirs) {
        await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
        for (const s of screens) {
          await app.run(`__pill.go({ project: null, screen: ${J(s.screen)} })`);
          await app.until(`!!document.querySelector(${J(`${s.scope} ${s.ready}`)})`, 30_000);
          await sleep(500);
          const own = await app.run(PROBE(s.scope));
          const m = await app.run(MEASURE(s.scope));
          const sideways = await app.run(SIDEWAYS(s.scope));
          await app.run(UNPROBE);
          seen.push({ tag: `${c.name} ${dir} ${s.name}`, own, sideways, ...m });
        }
      }
    } finally {
      console.log(`AKV_SR_BOUNDS ${J({ case: c.name, seen: seen.map((s) => ({ tag: s.tag, own: s.own, hidden: s.hidden, outside: s.outside.length, outsideBefore: s.outsideBefore, moved: s.movedCount, sideways: s.sideways })) })}`);
      await app.close();
    }
    assert.ok(seen.some((s) => s.own > 0), `a screen with hidden words of its own: ${J(seen.map((s) => [s.tag, s.own]))}`);
    for (const s of seen) {
      assert.equal(s.boxes, 1, `${s.tag}: its screen measured`);
      assert.equal(s.hidden, s.own + 2, `${s.tag}: its own hidden words and the two put in it`);
      assert.deepEqual(s.outside, [], `${s.tag}: every hidden word inside its screen`);
      assert.deepEqual(s.moved, [], `${s.tag}: nothing else moved for the rule (${s.movedCount})`);
      assert.deepEqual(s.sideways, { screen: 0, page: 0 }, `${s.tag}: nothing runs sideways`);
      // With the rule off the words put in it stand outside beside the sidebar (else nothing was tested).
      if (c.name === "desktop") assert.ok(s.outsideBefore > 0, `${s.tag}: the unplaced screen lets a hidden word out`);
    }
  });
}
