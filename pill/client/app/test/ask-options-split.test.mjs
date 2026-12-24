// An ask's options in a thread, at its full width and narrowed (itm_01MAADSR3VMQVW4WFWB29MN8QV; the owner's iPad in
// landscape split, 20 Dec 2026). The fieldset (`fieldset.aop`, `label.aop-o`) was laid out as a grid and each row centred
// its track (`align-content: center`), so in WebKit, with the thread narrowed by what opened beside it, a wrapped option
// kept a one-line row's height and spilled up over the question and down over the next option. The fieldset is a block
// now, its rows a flex column (`.aop-list`), each row a flex line from its top: nothing a row holds is outside it, and
// the question, the rows and the buttons under them never overlap, full width or narrowed.
// At 1440x900 (a mouse), 1366x1024 (the owner's iPad in landscape, a finger), 834x1194 (an iPad in portrait, a finger)
// and 390x844 (the phone, a finger), in Dark and in Light. `PILL_SHOTS=<dir>` keeps a picture of each cell.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { CHOICES, CONTEXT, NARROWED, OPTIONS, askParts, card, cmd, rows, settle } from "./ask-options-probes.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const BROWSER = !!process.env.CHROME;

const CELLS = [
  // `split`: wide enough for something beside the thread, which narrows it.
  { name: "desktop", width: 1440, height: 900, finger: false, split: true },
  { name: "ipad-landscape", width: 1366, height: 1024, finger: true, split: true },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true, split: false },
  { name: "phone", width: 390, height: 844, finger: true, split: false },
];

for (const cell of CELLS) {
  test(`${cell.name} ${cell.width}x${cell.height}: options never overlap, narrowed or not`, { skip: !BROWSER && "CHROME is not set" }, async (t) => {
    const app = await openApp({ width: cell.width, height: cell.height, hover: !cell.finger, signal: t.signal });
    try {
      if (cell.finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      }
      const title = `Venue split ${cell.name}`;
      const made = cmd(app.hub, "thread.create", { title, harness: "claude-code" });
      assert.ok(made.ok !== false, J(made).slice(0, 400));
      const thread = rows(app.hub, "thread").find((t) => t.title === title && !t.project)?.id;
      assert.ok(thread, "a thread outside any project");

      for (const mode of ["ink", "paper"]) {
        const tag = `(${cell.name} ${mode})`;
        const theme = mode === "ink" ? "dark" : "light";
        const ask = `Where we hold the launch ${tag}`;
        const raised = cmd(app.hub, "ask.raise", {
          thread,
          title: ask,
          context: CONTEXT,
          parts: askParts(),
        }, thread);
        assert.ok(raised.ok !== false, J(raised).slice(0, 400));
        assert.ok(rows(app.hub, "ask").some((a) => a.title === ask), "the ask is raised");

        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), cell.finger, `${tag} the pointer took`);
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
        await app.until(`!!${card(ask)}?.querySelector('fieldset.aop .aop-o')`, 30_000);
        await app.run(`document.fonts.ready.then(() => ${settle})`);

        step(`${tag} at rest: every option holds what it draws, nothing overlaps`);
        await app.run(`${card(ask)}.querySelector('fieldset.aop').scrollIntoView({ block: 'center' })`);
        await app.run(settle);
        const rest = await app.run(OPTIONS(card(ask)));
        console.log(`${tag} at rest: ${rest.rows} options, fieldset ${J(rest.widths)}px`);
        assert.equal(rest.rows, CHOICES.length, `${tag} the options are drawn`);
        assert.ok(rest.sets > 0 && rest.questions === rest.sets, `${tag} each option group's question above it was found and measured: ${rest.questions}/${rest.sets}`);
        assert.deepEqual(rest.faults, [], `${tag} at rest`);
        assert.equal(await app.run(`!!${card(ask)}.querySelector('fieldset.aop>legend.sr') && !!${card(ask)}.querySelector('fieldset.aop>.aop-list>label.aop-o')`), true, `${tag} the legend stays the fieldset's own, the rows in .aop-list`);
        if (SHOTS) await app.shot(join(SHOTS, `${cell.name}-${theme}-card.png`));

        if (cell.split) {
          step(`${tag} the thread narrowed, as by what opens beside it`);
          await app.run(NARROWED(true));
          await app.run(`${card(ask)}.querySelector('fieldset.aop').scrollIntoView({ block: 'center' })`);
          await app.run(settle);
          await app.run(settle);
          const split = await app.run(OPTIONS(card(ask)));
          console.log(`${tag} narrowed: fieldset ${J(split.widths)}px (was ${J(rest.widths)}px)`);
          assert.ok(split.widths[0] < rest.widths[0], `${tag} the thread is narrower: ${J([rest.widths, split.widths])}`);
          assert.equal(split.rows, CHOICES.length, `${tag} the options are still drawn, narrowed`);
          assert.ok(split.sets > 0 && split.questions === split.sets, `${tag} narrowed, the question above each group was found: ${split.questions}/${split.sets}`);
          assert.deepEqual(split.faults, [], `${tag} narrowed`);
          if (SHOTS) await app.shot(join(SHOTS, `${cell.name}-${theme}-narrowed.png`));
          await app.run(NARROWED(false));
        }
      }
    } finally {
      await app.close();
    }
  });
}
