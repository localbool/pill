// What a group's messages look like (P4b follow-up), in the browser. In the channel chat, a new speaker's name stands
// 14px under the cluster over it, and the time a mouse brings up under that cluster ends before the name starts. In the
// Assistant, Requests and Approved, an incoming bubble, Open thread on its card, and Show photo on a held picture each
// show against what they stand on: the panel on a desktop and a tablet, the ground on a phone, in Ink and in Paper.
// Needs a headless Chrome (`CHROME`) and a built hub.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { CLUSTERS, hoverOverName, openGroupChat, seedGroupChat } from "./group-chat-seed.mjs";

const J = JSON.stringify;
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;

test("a group's chat: 14px over each new speaker's name, the time on hover clear of it, 2px within a cluster", async () => {
  const app = await openApp({ hover: true });
  try {
    await openGroupChat(app, await seedGroupChat(app));
    const at = await app.run(CLUSTERS);
    const heads = at.filter((c) => !c.cont);
    assert.ok(heads.filter((c) => c.name).length >= 3, `named clusters one under another: ${J(at)}`);
    for (const c of heads) assert.equal(c.gap, 14, J(c));
    for (const c of at.filter((x) => x.cont)) assert.equal(c.gap, 2, J(c));
    assert.deepEqual(heads.slice(-4).map((c) => c.name), ["Jordan", "You", "Noor", "Jordan"], `each new speaker named: ${J(at)}`);
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const count = (await hoverOverName(app, 0))?.count ?? 0;
    assert.ok(count >= 2, "names to hover over");
    for (let i = 0; i < count; i++) {
      const h = await hoverOverName(app, i);
      assert.ok(h.time && h.timeTop >= h.bubbleBottom && h.clear >= 0, `the time clear of the bubble and the name: ${J(h)}`);
    }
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
  return { fill: own.backgroundColor, on: ground, step: Math.round(step * 100) / 100, border: own.borderTopWidth, radius: own.borderTopLeftRadius, shadow: own.boxShadow, h: Math.round(el.getBoundingClientRect().height) };
}`;
/** The least a tone steps off another in the kit: Paper's --control on its panel (app.css). */
const LEAST = 1.08;

test("the Assistant's Requests and Approved: an incoming bubble, Open thread and Show photo each show on what they stand on", async () => {
  const app = await openApp();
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
        await see("Approved's incoming bubble", ".asx .athr .atm:not(.ame) .abub");
        const open = await see("Open thread", ".asx .athc>.btn");
        assert.deepEqual([open.border, open.shadow, parseFloat(open.radius) >= open.h / 2], ["0px", "none", true], `a flat pill: ${J(open)}`);
        if (frame === "phone") assert.ok(open.h >= 44, `a finger's height: ${J(open)}`);
        await go("requests", asId("arq", 1));
        await see("a request's bubble", ".asx .amsgs .abub:not(.aatt)");
        await see("a held picture's bubble", ".asx .amsgs .abub.aatt");
        await see("Show photo", ".asx .abub.aatt .btn");
      }
    }
  } finally {
    await app.close();
  }
});
