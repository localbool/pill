// The Connect sheet's choice of level stays where it is as it is made: "Can do" lists more at one level than at another,
// and Read-only says a line of its own on some hosted sign-ins, so a sheet that grew and shrank with them moved the very
// control being pressed (12px on a desktop, 24px on a phone). Measured on the real app, at a desktop and a phone, for a
// list at every level, a list with Read-only's own line, and one plain line with it; and for Dia, whose consent stands over
// the control and says more at Standard (its sheet is Your Browser's, on a machine that says it is a Mac: `studioOs`).
//
//   CHROME=… node --test test/integrations-level-pin-e2e.test.mjs   (release pill-hub)

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { STUB } from "./integrations-stand-in.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const NOTE = /Sign-in may ask for write access/;

/** What each is there for, and the levels it offers. */
const SHEETS = [
  { id: "github", levels: ["Read-only", "Standard", "Admin"], list: true },
  { id: "resend", levels: ["Read-only", "Standard", "Admin"], list: true },
  { id: "stripe", levels: ["Read-only", "Standard"], list: true, note: true },
  { id: "better-stack", levels: ["Read-only", "Standard", "Admin"], list: true, note: true },
  { id: "attio", levels: ["Read-only", "Standard"], note: true },
];

const CAN = `document.querySelector('.um-int-sheet [data-k="can"]')`;
/** The control's place, the chosen level's words as a person sees them, and what a screen reader is given twice. */
const SEEN = `(() => {
  const can = ${CAN};
  const seg = can.querySelector('.u-seg').getBoundingClientRect();
  const lists = [...document.querySelectorAll('.um-int-sheet .um-int-room .um-int-scopes')];
  return {
    top: Math.round(seg.top * 10) / 10,
    left: Math.round(seg.left * 10) / 10,
    words: document.querySelector('.um-int-sheet').innerText,
    lists: lists.filter((l) => getComputedStyle(l).visibility === 'visible').length,
    read: lists.filter((l) => !l.closest('[aria-hidden="true"]')).length,
    focus: can.contains(document.activeElement),
  };
})()`;

const closeAll = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
};
async function open(app, id) {
  await closeAll(app);
  await app.run(`(__pill.integrations.openSetup(${J({ integration: id })}), true)`);
  await app.until(`!!${CAN}?.querySelector('.u-seg')`, 15_000);
  await wait(600);
}

/** `word` pressed, and the sheet as it settles. */
async function press(app, word) {
  const did = await app.run(`(() => { const b = [...${CAN}.querySelectorAll('.u-seg :is(button, [role=radio])')].find((e) => e.textContent.trim() === ${J(word)}); b?.focus(); b?.click(); return !!b; })()`);
  assert.ok(did, `${word} is there to press`);
  await wait(400);
  return app.run(SEEN);
}

for (const [view, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]])
  test(`${view}: the level control stays where it is at every level`, { timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, hover: view === "desktop", plugins: true, signal: t.signal });
    try {
      await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [] })} }), true)`);
      for (const s of SHEETS)
        await t.test(s.id, async () => {
          await open(app, s.id);
          const at = {};
          for (const l of [...s.levels, ...s.levels.slice().reverse()]) {
            const seen = await press(app, l);
            at[l] ??= seen;
            assert.deepEqual([seen.top, seen.left], [at[s.levels[0]].top, at[s.levels[0]].left], `${l}: the control moved`);
            assert.ok(seen.focus, `${l}: the control keeps the focus`);
            assert.deepEqual([seen.lists, seen.read], s.list ? [1, 1] : [0, 0], `${l}: one list is seen, and read`);
            assert.equal(NOTE.test(seen.words), !!s.note && l === "Read-only", `${l}: Read-only's own line, there alone`);
          }
        });
      await t.test("without the room it takes, the control would move: the measure sees it", async () => {
        await open(app, "github");
        await app.run(`(document.head.insertAdjacentHTML('beforeend', '<style id="no-room">.um-int-room > .um-int-room-x { display: none }</style>'), true)`);
        const [low, high] = [await press(app, "Read-only"), await press(app, "Standard")];
        await app.run(`(document.getElementById('no-room').remove(), true)`);
        assert.notEqual(low.top, high.top);
      });
    } finally {
      await app.close();
    }
  });

/** Your Browser's sheet with Dia chosen, its consent and its levels drawn. */
async function openDia(app) {
  await closeAll(app);
  await app.run(`(__pill.integrations.openSetup({ integration: "your-browser" }), true)`);
  const chip = `document.querySelector('.um-int-sheet .um-int-chips:not([data-wait]) .um-int-chip[data-browser="dia"]')`;
  await app.until(`!!${chip}`, 15_000);
  await app.run(`(${chip}.click(), true)`);
  await app.until(`${chip}?.getAttribute('aria-checked') === 'true' && !!${CAN}?.querySelector('.u-seg') && /own Dia on/.test(document.querySelector('.um-int-sheet').innerText)`, 15_000);
  await wait(600);
}
/** Dia's consent as a person sees it, and as a screen reader is given it. */
const SAID = `(() => {
  const all = [...document.querySelectorAll('.um-int-sheet .um-int-room .um-int-say')];
  const says = (l) => l.map((p) => p.textContent).join('\\n');
  return { seen: says(all.filter((p) => getComputedStyle(p).visibility === 'visible')), read: says(all.filter((p) => !p.closest('[aria-hidden="true"]'))) };
})()`;

for (const [view, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]])
  test(`${view}: Dia's consent says more at Standard, and the level control under it stays where it is`, { timeout: 300_000 }, async (t) => {
    const app = await openApp({ width, height, hover: view === "desktop", plugins: true, studioOs: "macOS 26.1", signal: t.signal });
    try {
      await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB({ poll: { kind: "pair_status", detected_browsers: ["chrome", "dia"], browsers: [] } }) });
      await app.send("Page.reload", {});
      await wait(300);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col') && Array.isArray(globalThis.__wbSent)", 30_000);
      await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [] })} }), true)`);
      await openDia(app);
      let first;
      for (const l of ["Read-only", "Standard", "Read-only"]) {
        const seen = await press(app, l);
        first ??= seen;
        assert.deepEqual([seen.top, seen.left], [first.top, first.left], `${l}: the control moved`);
        assert.ok(seen.focus, `${l}: the control keeps the focus`);
        const said = await app.run(SAID);
        assert.equal(said.seen, said.read, `${l}: what is seen is what is read`);
        assert.equal(/debug mode/.test(said.seen), l === "Standard", `${l}: debug mode is Standard's alone`);
      }
      if (view === "desktop") {
        await app.run(`(document.head.insertAdjacentHTML('beforeend', '<style id="no-room">.um-int-room > .um-int-room-x { display: none }</style>'), true)`);
        const [low, high] = [await press(app, "Read-only"), await press(app, "Standard")];
        assert.notEqual(low.top, high.top, "without the room it takes, the control would move: the measure sees it");
      }
    } finally {
      await app.close();
    }
  });
