// The one title line (design/title-line.css) and a phone's section bars (design/mobile-bar-line.css): the two sheets
// load one after the other and split by frame, never by proposal (what the files say: title-line-split.test.mjs, which
// needs no browser). Drawn in a headless Chrome on a real hub (target/release/pill-hub and the stand-in node; CHROME
// set) at a desktop (1440x900, a mouse), an iPad's portrait (834x1194, a finger) and a phone (390x844, a finger), in Ink
// and Paper:
//   - a desktop and an iPad: Routines, Usage, Channel setup, the In-app chat, Queue and Roles have their name 28px from
//     the pane's top (30 at most under a finger), the bars of the kit, the setup and the chat 56px tall;
//   - an iPad's sidebar: Home's name and a project's hold one height;
//   - a phone: Queue's and Roles' names stand in the screen's middle, and Back at its edge; right to left (by `dir` and by
//     the page's CSS `direction`) the name is in the middle too, Back at the right edge, and its chevron as far in from it as left to right.
//
//   TITLE_LINE_SHOTS=<dir> node --test test/title-line-browser.test.mjs     pictures, and geometry.json, for the audit

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.TITLE_LINE_SHOTS ? resolve(process.env.TITLE_LINE_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const geometry = {};

const VIEWS = [
  { view: "desktop", w: 1440, h: 900, finger: false },
  { view: "ipad", w: 834, h: 1194, finger: true },
  { view: "phone", w: 390, h: 844, finger: true, phone: true },
];

/** The shown screen's bar and name against its pane: heights, the name's middle from the pane's top and its centre. */
const GEO = `(() => {
  const R = (e) => e.getBoundingClientRect();
  const r = (n) => Math.round(n * 10) / 10;
  const shown = (e) => e.getClientRects().length > 0;
  const pane = [...document.querySelectorAll('.app.r27 > .main')].filter(shown).pop();
  if (!pane) return null;
  const bar = [...pane.querySelectorAll('.u-page > .u-bar, .iac-h, :scope > .mh, :scope > .pgh')].filter(shown).pop();
  const name = bar && [...bar.querySelectorAll('.u-bar-t, h1')].filter(shown)[0];
  if (!name) return null;
  // The chat's name has "In-app" under it: the two stand on the line together.
  const P = R(pane), B = R(bar), N = R(name.closest('.iac-who') ?? name);
  const words = document.createRange(); words.selectNodeContents(name);
  const W = R(words);
  // Back's chevron: its square, and what is drawn in it, each by how far in it is from either edge of the screen.
  const svg = bar.querySelector(':scope > .ib:first-child > svg'), ink = svg?.querySelector('use, path');
  const inset = (e) => (e ? [r(R(e).left), r(innerWidth - R(e).right)] : null);
  return { name: name.textContent.trim(), bar: r(B.height), line: r((N.top + N.bottom) / 2 - P.top), start: r(W.left - P.left), back: ((b) => (b ? r(R(b).left) : null))(bar.querySelector(':scope > .ib:first-child')), backEnd: ((b) => (b ? r(innerWidth - R(b).right) : null))(bar.querySelector(':scope > .ib:first-child')), chevron: inset(svg), ink: inset(ink), centre: r((W.left + W.right) / 2 - innerWidth / 2) };
})()`;

/** The sidebar's head: Home's name or a project's. */
const HEAD = `(() => { const e = [...document.querySelectorAll('.app.r27 > .col > .pj')].find((x) => x.getClientRects().length); return e ? Math.round(e.getBoundingClientRect().height * 10) / 10 : null; })()`;

for (const { view, w, h, finger, phone } of process.env.CHROME ? VIEWS : []) {
  test(`${view} (${w}x${h}, ${finger ? "a finger" : "a mouse"}), Ink and Paper: ${phone ? "a section's name in the middle of its bar" : "every name on one line"}`, { timeout: 600_000 }, async (t) => {
    const app = await openApp({ width: w, height: h, plugins: true, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
      const project = app.world.projects[0];
      const bad = [];
      for (const mode of ["ink", "paper"]) {
        const look = mode === "ink" ? "dark" : "light";
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)} && !!document.documentElement.dataset.uAt`, 30_000);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), finger, `${view}: the pointer`);
        const now = Date.now();
        await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 1, thread: "thr_stand_in", typing: false, reactions: {}, in_app_read_at: now, messages: [{ message_id: "m1", side: "in", text: "Moved to Thursday 15:00.", at: now - 120_000 }] } })})`);

        const at = async (key, to, name) => {
          await app.run(to);
          await app.until(`(() => { const g = ${GEO}; return !!g && ${name ? `g.name === ${J(name)}` : `!!document.querySelector('.main .iac-h')`}; })()`, 20_000).catch((e) => assert.fail(`${view} ${look} ${key} not drawn: ${e.message}`));
          await wait(600);
          const g = await app.run(GEO);
          geometry[`${view}-${look}-${key}`] = g;
          if (SHOTS) await app.shot(join(SHOTS, `${view}-${look}-${key}.png`));
          return g;
        };
        const go = (place) => `__pill.go(${J(place)})`;
        /** The screen drawn now, turned right to left one way or the other, measured, and turned back. */
        const turned = async (key) => {
          const got = {};
          for (const [way, on, off] of [
            ["dir", `document.documentElement.dir = 'rtl'`, `document.documentElement.removeAttribute('dir')`],
            ["css", `document.documentElement.style.direction = 'rtl'`, `document.documentElement.style.removeProperty('direction')`],
          ]) {
            await app.run(`${on}; true`);
            await wait(300);
            assert.equal(await app.run(`getComputedStyle(document.querySelector('.app.r27 > .main')).direction`), "rtl", `${view} ${look} ${key}: turned by ${way}`);
            got[way] = geometry[`${view}-${look}-${key}-rtl-${way}`] = await app.run(GEO);
            if (SHOTS && way === "dir") await app.shot(join(SHOTS, `${view}-${look}-${key}-rtl.png`));
            await app.run(`${off}; true`);
            await wait(200);
          }
          return got;
        };
        const queue = await at("queue", go({ project: null, screen: { kind: "queue" } }), "Queue");
        const queueRtl = phone ? await turned("queue") : {};
        const roles = await at("roles", go({ project, screen: { kind: "roles" } }), "Roles");
        const rolesRtl = phone ? await turned("roles") : {};
        const say = (key, what) => bad.push(`[${view} ${look} ${key}] ${what}`);
        if (phone) {
          for (const [key, g] of Object.entries({ queue, roles })) {
            if (Math.abs(g.centre) > 0.5) say(key, `the name ${g.centre}px off the screen's middle`);
            if (g.back !== 0) say(key, `Back ${g.back}px from the screen's edge`);
          }
          for (const [key, ways] of Object.entries({ queue: queueRtl, roles: rolesRtl }))
            for (const [way, g] of Object.entries(ways)) {
              if (Math.abs(g.centre) > 0.5) say(`${key} rtl ${way}`, `the name ${g.centre}px off the screen's middle`);
              if (g.backEnd !== 0) say(`${key} rtl ${way}`, `Back ${g.backEnd}px from the screen's right edge`);
              // The box alone says nothing of the chevron in it. Turned by `dir` its drawing is mirrored too (rtl-chevrons.css).
              const ltr = { queue, roles }[key];
              if (!ltr.chevron || !(ltr.chevron[0] > 8)) say(key, `no chevron in from the edge: ${J(ltr.chevron)}`);
              else if (Math.abs(g.chevron[1] - ltr.chevron[0]) > 0.5) say(`${key} rtl ${way}`, `the chevron ${g.chevron[1]}px in from the right edge, ${ltr.chevron[0]} from the left`);
              if (way === "dir" && Math.abs(g.ink[1] - ltr.ink[0]) > 0.5) say(`${key} rtl ${way}`, `the chevron's point ${g.ink[1]}px in from the right edge, ${ltr.ink[0]} from the left`);
            }
          continue;
        }
        const setup = await at("channel-setup", `(location.hash = '#/assistant/lines/add', true)`, "Add a channel");
        const chat = await at("in-app", go({ project: null, screen: { kind: "in-app" } }), null);
        const routines = await at("routines", go({ project, screen: { kind: "runs" } }), "Routines");
        const usage = await at("usage", go({ project: null, screen: { kind: "usage" } }), "Usage");
        for (const [key, g] of Object.entries({ queue, roles, setup, chat, routines, usage })) if (g.line < 27 || g.line > (finger ? 30.5 : 29)) say(key, `the name ${g.line}px from the pane's top, not 28`);
        for (const [key, g] of Object.entries({ setup, chat, routines, usage })) if (g.bar !== 56) say(key, `the bar ${g.bar}px tall, not 56`);
        // The sidebar's head: Home's, then a project's.
        await app.run(go({ project: null, screen: { kind: "none" } }));
        await wait(600);
        const home = await app.run(HEAD);
        await app.run(go({ project, screen: { kind: "none" } }));
        await wait(600);
        const own = await app.run(HEAD);
        geometry[`${view}-${look}-sidebar`] = { home, project: own };
        if (home === null || own === null) say("sidebar", `no head: ${J({ home, own })}`);
        else if (finger && Math.abs(home - own) > 0.5) say("sidebar", `Home's head ${home}px tall, a project's ${own}`);
      }
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
      if (SHOTS) writeFileSync(join(SHOTS, "geometry.json"), J(geometry, null, 1));
    }
  });
}
