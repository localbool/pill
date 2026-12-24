#!/usr/bin/env node
// Pictures of a thread whose session began again in place, twice (UI Quality Gate L2/L3; spec waves/active #24571
// §1.3): a `Context cleared` divider (a routine's run cleared it) and a `Session rotated` divider (rotated with a
// brief), each a hairline between turns with its label at the centre. Desktop 1440x900 (mouse), tablet 834x1194 and
// phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). The turns are told as a node tells them
// (`/__demo/say`: a turn's start, the message it took, the node's note, the reply), so the dividers stand where the
// client puts them. Not a test: what each picture measured (each divider's label, height, room above and below, its
// edge clearance, the hairline's colour, and any button that would clear context by hand) goes to notes.txt beside it.
//
//   CHROME=/path/to/chrome node test/rotation-divider-shots.mjs [<folder>]   (default test-results/rotation-divider)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? process.env.SHOTS_OUT ?? join(HERE, "../test-results/rotation-divider"));
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

// As the node writes them (`node/src/drive.rs`): the divider it says, and its words for an older client.
const CLEARED = "Context cleared: this thread's agent continues on a fresh harness session, with no earlier message replayed. Everything earlier stays in this thread and in Memory.";
const ROTATED = "New session: this thread's agent continues on a fresh harness session, given a short brief of what came before. Everything earlier stays in this thread and in Memory.";

/**
 * Each divider as drawn: its label, box, the room around it, how flush its rule sits with the turns' column (0 is
 * flush), the hairline's colour; its separator and what that holds focusable (none), the time's spoken label; and any
 * clear-context button.
 */
const measure = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const msgs = document.querySelector('.th .msgs');
  const m = msgs ? box(msgs) : null;
  const column = [...document.querySelectorAll('.th .msgs > :is(.ag, .me, .sys, .frm)')].map(box);
  const colLeft = column.length ? Math.min(...column.map((c) => c.left)) : null;
  const colRight = column.length ? Math.max(...column.map((c) => c.right)) : null;
  const dividers = [...document.querySelectorAll('.th .msgs > .tdiv')].map((d) => {
    const b = box(d), prev = d.previousElementSibling, next = d.nextElementSibling;
    const rules = [...d.querySelectorAll('.tdiv-r')];
    const sep = d.querySelector('[role=separator]');
    const line = rules[0] ? getComputedStyle(rules[0]) : null;
    const label = d.querySelector('.tdiv-a');
    const time = d.querySelector('time.tdiv-l');
    const r0 = rules[0] ? box(rules[0]) : b, r1 = rules[rules.length - 1] ? box(rules[rules.length - 1]) : b;
    return {
      label: label?.textContent.trim() ?? '',
      separators: d.querySelectorAll('[role=separator]').length,
      separatorOn: sep ? sep.className : null, separatorLabel: sep?.getAttribute('aria-label') ?? null,
      focusableInSeparator: sep ? sep.querySelectorAll('a, button, input, [tabindex]').length + (sep.hasAttribute('tabindex') ? 1 : 0) : null,
      outerRole: d.getAttribute('role'),
      timeAria: time?.getAttribute('aria-label') ?? '', title: time?.getAttribute('title') ?? '', timeTab: time?.getAttribute('tabindex') ?? null,
      drawnHidden: [...(time?.querySelectorAll('span') ?? [])].every((s) => s.getAttribute('aria-hidden') === 'true'),
      h: Math.round(b.height), above: prev ? Math.round(b.top - box(prev).bottom) : null, below: next ? Math.round(box(next).top - b.bottom) : null,
      left: m ? Math.round(b.left - m.left) : null, right: m ? Math.round(m.right - b.right) : null,
      flushLeft: colLeft == null ? null : Math.round(r0.left - colLeft), flushRight: colRight == null ? null : Math.round(colRight - r1.right),
      hairline: line ? line.backgroundColor + ' ' + line.height : '', color: getComputedStyle(label ?? d).color,
    };
  });
  const clearButtons = [...document.querySelectorAll('button, [role=button], [role=menuitem]')].filter((b) => /clear\\s+(the\\s+)?context|clear\\s+session|rotate\\s+session/i.test(b.textContent + ' ' + (b.getAttribute('aria-label') ?? ''))).length;
  return { dividers, clearButtons };
})()`;

// Each frame a demo of its own (its hover flags and touch emulation as the frame needs them), its thread told anew.
for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Inbox watch", harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const id = made.output.row.id;
    // The demo's own member, by its id (the hub refuses one that is not a member id).
    const memberId = await app.run(`__pill.the().status.member`);
    if (!/^mem_/.test(memberId ?? "")) throw new Error(`no member id: ${J(memberId)}`);
    const member = { kind: "member", member: memberId };
    const routine = { kind: "system", summary: "Routine ran" };
    const say = async (entries) => {
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread: id, entries }) }).then((r) => r.json());
      if (!said.ok) throw new Error(J(said));
      await wait(900);
    };
    await say([
      { kind: "message", from: routine, text: "Look for new mail since the last run and file anything that needs an answer." },
      { kind: "action", label: "Read 14 messages", state: "done" },
      { kind: "text", text: "Two need an answer: the invoice from Harbor Print and Sam's question about Thursday. Both are filed." },
    ]);
    await say([
      { kind: "message", from: routine, text: "Look for new mail since the last run and file anything that needs an answer." },
      { kind: "note", text: CLEARED, divider: "cleared" },
      { kind: "action", label: "Read 3 messages", state: "done" },
      { kind: "text", text: "Nothing new needs an answer. The newsletter and two receipts are archived." },
    ]);
    await say([
      { kind: "message", from: member, text: "What did Sam say about Thursday?" },
      { kind: "note", text: ROTATED, divider: "rotated" },
      { kind: "text", text: "He can move the review to 15:00 if the deck is ready by noon. I filed it as a task for you." },
    ]);
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`document.querySelectorAll('.th .msgs > .tdiv').length === 2`, 20_000);
      await wait(700);
      // The first divider near the top of the pane, so both stand in the picture where the screen holds them.
      await app.run(`(document.querySelector('.th .msgs > .tdiv').scrollIntoView({ block: ${J(device === "phone" ? "start" : "center")} }), true)`);
      await wait(500);
      const m = await app.run(measure);
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.shot(join(out, `${name}.png`));
      // Focused, the time it began takes the label's place (the full date is its title).
      if (!touch) {
        await app.run(`(document.querySelector('.th .msgs > .tdiv .tdiv-l').focus(), true)`);
        await wait(250);
        await app.shot(join(out, `${name}-focus.png`));
        await app.run(`(document.activeElement?.blur(), true)`);
      }
      notes.push(`${name}: ${J(m)}`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
