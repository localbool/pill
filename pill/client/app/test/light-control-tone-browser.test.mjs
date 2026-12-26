// What a control on a panel is drawn in (design/light-control-on-panel): in Light a step past the panel, as in Dark, never
// the page's own colour, which looked like a hole cut in the panel. On the running app: an open ask's chosen option, its
// "Recommended" tag and its answer bar; the composer's chips; a phone's Settings; and a panel's row pointed at.
//
//   LIGHT_SHOTS=<folder> also keeps a picture of each.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { CELLS, openAsk, paneOf, setCell } from "./ask-answer-bar-lib.mjs";
import { away, pointAt, tone } from "./light-control-tone-lib.mjs";

const J = JSON.stringify;
const SHOTS = process.env.LIGHT_SHOTS ? resolve(process.env.LIGHT_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/** A project's thread and two asks in it, each a choice whose first option is recommended. */
function seed(hub) {
  const project = madeId(cmd(hub, "project.create", { name: "Spring launch" }));
  const thread = madeId(cmd(hub, "thread.create", { project, title: "Plan the launch week" }));
  const where = { id: "where", kind: "choice", question: "Where should the launch be?", recommended: "hall", options: [{ id: "hall", label: "The old hall", consequence: "Seats 200, booked for us." }, { id: "roof", label: "The roof terrace", consequence: "Weather permitting." }, { id: "park", label: "The park", consequence: "Needs a permit by Friday." }] };
  const raise = (title, parts) => {
    const out = cmd(hub, "ask.raise", { title, context: "The invitations go out once the place is known.", parts }, thread);
    const id = madeId(out) ?? rows(hub, "ask").find((x) => x.title === title)?.id;
    assert.ok(id, J(out).slice(0, 400));
    return id;
  };
  assert.ok(project && thread);
  // Of two questions, each is a card; of one, its options stand on the page and its comment is the answer bar's.
  return { project, thread, cards: raise("Settle where the launch is, and its name", [where, { id: "name", kind: "text", question: "What do we call the evening?" }]), one: raise("Settle where the launch is", [where]) };
}

/** What Light was before: a control the page's own colour, and the tag the card's showing through. For the pictures alone. */
const WAS = "html[data-mode=paper],html[data-mode=paper] .pd[data-mode]{--u-control:var(--u-paper)!important}.aop .aop-o:is(:hover,:has(>input:checked)) .aop-r{background:var(--surf)!important}";
const shot = async (app, name, light) => {
  if (!SHOTS) return;
  await app.shot(join(SHOTS, `${name}-${light ? "light" : "dark"}.png`));
  if (!light) return;
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'was'; s.textContent = ${J(WAS)}; document.head.append(s); return true; })()`);
  await sleep(300);
  await app.shot(join(SHOTS, `${name}-light-before.png`));
  await app.run(`(document.getElementById('was').remove(), true)`);
  await sleep(300);
};

for (const [what, cellName] of [["desktop", "desktop-page"], ["tablet", "ipad-portrait-page"], ["phone", "phone"]]) {
  test(`${what}: a control on a panel is a step past it, never the page's colour, in Ink and Paper; the answer bar's field still shows on its tray`, async (t) => {
    const cell = CELLS.find((c) => c.name === cellName);
    const app = await openApp({ width: cell.width, height: cell.height, hover: !cell.finger, quiet: true, signal: t.signal });
    const faults = [];
    const hold = (ok, said, m) => void (ok || faults.push(`${said}: ${J(m)}`));
    try {
      const s = seed(app.hub);
      for (const mode of ["ink", "paper"]) {
        const at = `${what} ${mode}`, light = mode === "paper";
        const said = {};
        await setCell(app, cell, mode);
        for (const which of ["cards", "one"]) {
          const seen = (said[which] = {}), id = s[which];
          await openAsk(app, cell, s, id);
          const pane = paneOf(id), option = (n) => `${pane}.querySelectorAll('.aop .aop-o')[${n}]`, tag = `${pane}.querySelector('.aop .aop-r')`;
          await app.run(`(() => { const i = ${option(0)}.querySelector('input'); if (!i.checked) i.click(); return true; })()`);
          await app.until(`${option(0)}.querySelector('input').checked && !!${tag}`, 5000);
          await sleep(300);
          seen.chosen = await app.run(tone(option(0)));
          seen.tag = await app.run(tone(tag));
          await shot(app, `ask-${which}-${what}`, light);
          for (const [k, m, least] of [["the chosen option", seen.chosen, 1.07], ["Recommended on it", seen.tag, 1.12]]) {
            hold(m.off >= least && !m.page && m.darker === light && m.words >= 4.5, `${at} ${which}, ${k}`, m);
          }
          if (cell.finger) continue;
          await pointAt(app, option(0));
          seen.tagHovered = await app.run(tone(tag));
          hold(seen.tagHovered.off >= 1.12, `${at} ${which}, Recommended on the option pointed at`, seen.tagHovered);
          await pointAt(app, option(1));
          seen.hovered = await app.run(tone(option(1)));
          hold(seen.hovered.off >= 1.04 && !seen.hovered.page && seen.hovered.darker === light, `${at} ${which}, an option pointed at`, seen.hovered);
          await away(app);
        }
        // The one question's answer bar: what stands on its tray. Folded on a phone, the field is behind its icon.
        const bar = paneOf(s.one);
        for (const [k, el] of [["field", `${bar}.querySelector('.akb .akf-r')`], ["icon", `${bar}.querySelector('.akb-acts > .akb-cm')`]]) {
          if (!(await app.run(`!!${el}?.getClientRects().length`))) continue;
          said[k] = await app.run(tone(el));
          hold(said[k].off >= 1.12 && said[k].page === light, `${at}, the answer bar's ${k}: the page's colour in Light alone`, said[k]);
        }
        hold(said.field || said.icon, `${at}: a field or its icon in the bar`, said);

        // The composer's chips, on its panel.
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(s.thread)} } })`);
        const chip = `[...document.querySelectorAll('.comp .u-btn:is(.u-mp-chip, .u-mp-place)')].find((e) => e.getClientRects().length)`;
        // At rest a phone's composer is one line, its chips under the words once something is written.
        const words = `document.querySelector('.comp .rte')`;
        await app.until(`!!${words}`, 20_000);
        if (cell.phone && !(await app.run(`!!${chip}`))) {
          await app.run(`(${words}.focus(), true)`);
          await app.send("Input.insertText", { text: "Book the hall" });
        }
        await app.until(`!!${chip}`, 20_000);
        await sleep(500);
        said.chip = await app.run(tone(chip));
        hold(said.chip.off >= 1.07 && !said.chip.page && said.chip.darker === light && said.chip.words >= 4.5, `${at}, a composer's chip`, said.chip);
        await shot(app, `composer-${what}`, light);

        // Settings: on a phone each list is a panel, and a control on it takes the step it says.
        await app.run(`(location.hash = '#/settings/general', true)`);
        await app.until(`!!document.querySelector('.us-page .us-row')`, 20_000);
        await sleep(700);
        await shot(app, `settings-${what}`, light);
        if (cell.phone) {
          const probe = `document.getElementById('lct')`;
          await app.run(`(() => { const b = document.createElement('b'); b.id = 'lct'; b.style.cssText = 'position:absolute;background-color:var(--u-step)'; document.querySelector('.us-page .us-rows').append(b); return true; })()`);
          said.settings = await app.run(tone(probe));
          await app.run(`(${probe}.remove(), true)`);
          hold(said.settings.off >= 1.07 && !said.settings.page && said.settings.darker === light, `${at}, the step on a Settings list`, said.settings);
        }
        console.log(`tones ${at} ${J(said)}`);
      }
      assert.deepEqual(faults, []);
    } finally {
      await app.close();
    }
  });
}
