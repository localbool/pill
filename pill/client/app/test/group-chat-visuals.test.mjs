// What a group's messages look like (P4b follow-up), in the browser. In the channel chat, a new speaker's name stands
// 18px under the cluster over it where a mouse hovers, the time it brings up there 4px clear of the name, and 14px where
// a finger does, the time always shown. In the Assistant, Requests and Approved, both sides' bubbles, Open thread on its
// card, and a held picture's Show photo and its opened frame each show against what they stand on (the panel on a desktop
// and a tablet, the ground on a phone), and the two sides' bubbles differ, in Ink and in Paper.
// Needs a headless Chrome (`CHROME`) and a built hub.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { CLUSTERS, hoverOverName, openGroupChat, openHeldPhoto, seedGroupChat } from "./group-chat-seed.mjs";

const J = JSON.stringify;
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;

test("a group's chat: 18px over each new speaker's name and the time on hover 4px clear of it, 14px to a finger, 2px within a cluster", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    await openGroupChat(app, await seedGroupChat(app));
    const at = await app.run(CLUSTERS);
    const heads = at.filter((c) => !c.cont);
    assert.ok(heads.filter((c) => c.name).length >= 3, `named clusters one under another: ${J(at)}`);
    for (const c of heads) assert.equal(c.gap, 18, J(c));
    for (const c of at.filter((x) => x.cont)) assert.equal(c.gap, 2, J(c));
    assert.deepEqual(heads.slice(-4).map((c) => c.name), ["Jordan", "You", "Noor", "Jordan"], `each new speaker named: ${J(at)}`);
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const count = (await hoverOverName(app, 0))?.count ?? 0;
    assert.ok(count >= 2, "names to hover over");
    for (let i = 0; i < count; i++) {
      const h = await hoverOverName(app, i);
      assert.ok(h.time && h.timeTop >= h.bubbleBottom && h.clear >= 4, `the time clear of the bubble and the name: ${J(h)}`);
    }
    // A finger: nothing hovers, so the time stands in the flow and the 14px stays.
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`matchMedia('(any-hover: none)').matches`);
    // The time fades in (.12s): read once it has.
    await app.until(`[...document.querySelectorAll('.s10k .rn>.chts')].every((t) => getComputedStyle(t).opacity === '1')`, 5_000);
    const touch = (await app.run(CLUSTERS)).filter((c) => !c.cont);
    assert.equal(touch.length, heads.length);
    for (const c of touch) assert.deepEqual([c.gap, c.time.shown, c.time.floats], [14, "1", false], J(c));
  } finally {
    await app.close();
  }
});

/** The ground an element is seen on (the nearest one behind it that is painted), and how far its fill steps off it. */
const GROUNDS = `(sel) => {
  const el = document.querySelector(sel); if (!el) return null;
  const own = getComputedStyle(el);
  const clear = (c) => /^(rgba\\(\\d+, \\d+, \\d+, 0\\)|transparent)$/.test(c);
  let on = el.parentElement;
  while (on && clear(getComputedStyle(on).backgroundColor)) on = on.parentElement;
  const ground = on ? getComputedStyle(on).backgroundColor : null;
  const lum = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const step = clear(own.backgroundColor) || !ground ? 1 : ((a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05))(lum(own.backgroundColor), lum(ground));
  return { fill: own.backgroundColor, on: ground, step: Math.round(step * 100) / 100, border: own.borderTopWidth, radius: own.borderTopLeftRadius, clip: own.backgroundClip, shadow: own.boxShadow, h: Math.round(el.getBoundingClientRect().height) };
}`;
/** The least a tone steps off another in the kit: Paper's --control on its panel (app.css). */
const LEAST = 1.08;
const lum = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };

test("the Assistant's Requests and Approved: each side's bubble, Open thread, Show photo and the opened picture show on what they stand on, and the two sides differ", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    for (const [frame, width, height] of [["desktop", 1440, 900], ["tablet", 834, 1194], ["phone", 390, 844]]) {
      const finger = frame !== "desktop";
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const mode of ["ink", "paper"]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        await app.run(`__pill.assistant.fixture({})`);
        const go = (tab, sel) => app.run(`__pill.go({ project: null, screen: ${J({ kind: "assistant", tab, sel })} })`);
        const see = async (what, sel) => {
          await app.until(`!!document.querySelector(${J(sel)})`, 15_000);
          const g = await app.run(`(${GROUNDS})(${J(sel)})`);
          assert.ok(g.step >= LEAST, `${frame} ${mode}: ${what} shows on its ground: ${J(g)}`);
          return g;
        };
        await go("approved", asId("ctc", 2));
        await app.until(`!!document.querySelector('.asx .adp .aviewh [data-slot=segmented-control-item]')`, 15_000);
        assert.equal(await app.run(`document.querySelector('.asx').classList.contains('aphn')`), frame === "phone", `${frame}: its own layout`);
        await app.run(`[...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat').click()`);
        const them = await see("Approved's incoming bubble", ".asx .athr .atm:not(.ame) .abub");
        const mine = await see("Approved's outgoing bubble", ".asx .athr .atm.ame .abub");
        const apart = contrast(them.fill, mine.fill);
        assert.ok(apart >= LEAST, `${frame} ${mode}: the two sides' bubbles differ: ${J({ them: them.fill, mine: mine.fill, apart })}`);
        const open = await see("Open thread", ".asx .athc>.btn");
        // A finger's is 36px painted in its 44: a clear 4px edge above and below, the fill kept off it, 18px round where it paints.
        if (finger) assert.deepEqual([open.border, open.clip, open.radius, open.h, open.shadow], ["4px", "padding-box", "18px 22px", 44, "none"], `${frame} ${mode}: a flat pill, 36 in 44: ${J(open)}`);
        else assert.deepEqual([open.border, open.shadow, parseFloat(open.radius) >= open.h / 2], ["0px", "none", true], `a flat pill: ${J(open)}`);
        if (frame === "phone" && mode === "ink") assert.ok(open.step >= 1.15, `phone ink: Open thread is raised off its card: ${J(open)}`);
        await go("requests", asId("arq", 1));
        await see("a request's bubble", ".asx .amsgs .abub:not(.aatt)");
        await see("a held picture's bubble", ".asx .amsgs .abub.aatt");
        await see("Show photo", ".asx .abub.aatt .btn");
        const photo = await openHeldPhoto(app);
        assert.ok(photo.name && photo.clear, `${frame} ${mode}: the opened picture's name in full view: ${J(photo)}`);
        await see("the opened picture's frame", ".asx .abub.aatt .aph");
        await see("Hide photo", ".asx .abub.aatt .btn");
      }
    }
  } finally {
    await app.close();
  }
});
