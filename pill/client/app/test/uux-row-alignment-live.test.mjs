// A row's words and what it ends with share one line, measured in a headless Chrome (itm_01MA5ACWNSHNSHREE8HKRKZEK4;
// the stylesheets' own rules, read with no page, are `uux-row-alignment.test.mjs`). On the desktop (1440x900, a mouse),
// the owner's iPad in landscape (1376x1032, a finger), an iPad in portrait (834x1194, a finger) and the phone
// (390x844, a finger), in Dark and Light, on the rich seed:
// - the sidebar's rows (nav rows with their counts and marks, discussions with their time, running mark and Draft,
//   outcomes), one-line and wrapped: each thing a row ends with stands on the middle of its words' first line, and a
//   one-line row's words have as much room above as below;
// - Routines' list and a routine's runs: every column on the name's (the time's) first line, the contents in the
//   row's middle;
// - the Inbox's notices: Dismiss and the project's mark on the title's first line; an ask's options: the mark on the
//   option's first line, the room above and below alike;
// - the phone's machines (Settings > Places): the state and mark on the name, and with nothing under the name the
//   chevron and More too;
// - a Settings code line (Form.tsx's LCode, mounted): its first line on Copy's middle.
// Each centre within TOLERANCE (1.5px) of the first line's. What could not be reached is said, never passed in silence:
// the sidebar's, the Inbox's and the code line's rows must be there on every view.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { CLEAN, OPEN_ASK, OPEN_NOTICES, OPEN_PHONE_NOTICES, OPEN_ROUTINE, OPTIONS, RUNS, SCREENS, TOLERANCE, VIEWS, go } from "./uux-row-alignment.mjs";

/** The measures that are off, said in words. */
function faults(rows, where) {
  return rows
    .filter((r) => Math.abs(r.delta) > TOLERANCE)
    .map((r) =>
      r.end === "room"
        ? `${where} ${r.where} "${r.row}": ${r.top}px above its words, ${r.bottom}px below (row ${r.h}px)`
        : `${where} ${r.where} "${r.row}" (${r.lines} line${r.lines === 1 ? "" : "s"}${r.made ? ", made" : ""}): .${r.end} sits ${r.delta}px ${r.delta < 0 ? "above" : "below"} the first line's middle`,
    );
}

for (const view of VIEWS) {
  test(`${view.name} ${view.width}x${view.height}${view.finger ? " (a finger)" : ""}: what each row ends with stands on its first line, Dark and Light`, async (t) => {
    const app = await openApp({ width: view.width, height: view.height, hover: !view.finger, rich: true, signal: t.signal });
    try {
      const bad = [];
      const seen = {};
      const missed = [];
      const count = (where, rows) => {
        for (const r of rows) seen[r.where] = (seen[r.where] ?? 0) + 1;
        bad.push(...faults(rows, where));
      };
      for (const mode of ["ink", "paper"]) {
        for (const s of SCREENS) {
          if (s.phone && view.width > 600) continue;
          const where = `[${view.name} ${mode}] ${s.name}:`;
          await go(app, view, mode, s.hash, s.ready);
          assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), view.finger, `${where} the pointer took`);
          if (s.name === "inbox" && (await app.run(OPEN_NOTICES))) await app.until(`!!document.querySelector('ul.al.akrl>li.akno')`, 10_000).catch(() => {});
          const m = await app.run(s.probe);
          // A wide notice with a preview under its title stays compact (64 at most; 96 with a file).
          for (const h of m.heights ?? []) {
            if (h.wide && (h.pv || h.att)) console.log(`${where} wide notice row ${h.att ? "with a file" : "with a preview"}: ${h.h}px`);
            if (h.wide && h.h > (h.att ? 96 : 64)) bad.push(`${where} a wide notice row is ${h.h}px, over ${h.att ? 96 : 64}`);
          }
          if (!m.out.length) missed.push(`${where} nothing measured${m.note ? ` (${m.note})` : ""}`);
          count(where, m.out);
          await app.run(CLEAN);
          if (s.name === "routines" && (await app.run(OPEN_ROUTINE))) {
            await app.until(`!!document.querySelector('.rt-run, .rt-led, .rt-pane')`, 10_000).catch(() => {});
            const r = await app.run(RUNS);
            await app.run(CLEAN);
            if (!r.out.length) missed.push(`${where} a routine's page: no run to measure`);
            count(`${where} a routine's page:`, r.out);
          }
          if (s.name === "inbox" && (await app.run(OPEN_ASK))) {
            await app.until(`!!document.querySelector('.aop .aop-o')`, 10_000).catch(() => {});
            const o = await app.run(OPTIONS);
            if (!o.out.length) missed.push(`${where} an ask: no option to measure`);
            count(`${where} an ask:`, o.out);
          }
          // The phone's Inbox: its Notices tab too (Dismiss on a notice's first line), where it has any.
          if (s.name === "inbox" && view.width <= 600 && (await go(app, view, mode, s.hash, s.ready), await app.run(OPEN_PHONE_NOTICES))) {
            await app.until(`!!document.querySelector('.mbi .mbi-r.mbi-no, .mbi .mbi-nil')`, 10_000).catch(() => {});
            const n = await app.run(s.probe);
            if (!n.out.length) missed.push(`${where} the phone's Notices tab: nothing measured${n.note ? ` (${n.note})` : ""}`);
            count(`${where} Notices tab:`, n.out);
          }
        }
      }
      if (bad.length) console.log(`${view.name}: off\n  ${bad.join("\n  ")}`);
      console.log(`${view.name}: measured ${JSON.stringify(seen)}${missed.length ? `; not reached: ${missed.join("; ")}` : ""}`);
      // The rows the rich seed always draws, on every view.
      // The phone's column has no nav rows (the Dock has them) and its routines are the kit's own rows.
      // A kind measured on a mounted copy says "(fixture)", apart from the rows the app drew. The Inbox's notices on the
      // desktop are its one-line rows (the um-needs column at 900 and over), on an iPad in portrait its two-line ones;
      // the phone's Inbox is MobileInbox's own rows, measured as drawn.
      const want = view.width <= 600
        ? [/^sidebar discussion$/, /^inbox ask \(phone\)$/, /^ask option$/, /^places machine$/, /^settings code \(fixture\)$/]
        : [/^sidebar nav$/, /^sidebar discussion$/, /^routines row$/, /^routine run/, /^ask option$/, /^settings code \(fixture\)$/,
           view.name === "desktop" ? /^inbox notice.*wide/ : view.name === "ipad-portrait" ? /^inbox notice.*narrow/ : /^inbox notice/];
      for (const kind of want) assert.ok(Object.keys(seen).some((k) => kind.test(k) && seen[k] > 0), `${view.name}: no row measured for ${kind} (${JSON.stringify(seen)}; ${missed.join("; ")})`);
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
    }
  });
}
