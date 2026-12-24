// Screenshots of entity chips and their hover card, for a look: in Dark and in Light, at 1440, 834 and 390. At each,
// an agent's words with a task in progress (the ring), a stuck one, a closed one, a thread and an outcome, a member's
// reference bar holding stateful task chips (the narrowest place a state label sits), then the card on each kind.
//   node test/entity-hover-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = process.argv[2] ?? "/tmp/ehshots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  [1440, 900],
  [834, 1194],
  [390, 844],
];
const app = await openApp();
try {
  const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent);
  const discussion = rows(app.hub, "thread").find((t) => t.title === "Client address in the dashboard");
  const project = outcome.project;
  const projectName = rows(app.hub, "project").find((p) => p.id === project).name;
  const file = (title) => cmd(app.hub, "item.file", { project, outcome: outcome.id, title, closes_on: { kind: "manual" } }).result.output.item;
  const task = file("Wire the hover card to every chip in a thread");
  cmd(app.hub, "item.claim", { item: task, thread: discussion.id, lease: 3_600_000 });
  const stuck = file("Book the venue for the spring launch before the events team closes bookings");
  cmd(app.hub, "item.stuck", { item: stuck, reason: "The venue has not answered our two emails since Monday." });
  const done = file("Read the hover docs");
  cmd(app.hub, "item.close", { item: done, proof: { kind: "manual", note: "Read the whole page, kept the notes." } });
  const ref = (id, title) => ({ kind: "task", id, title, project, project_name: projectName });
  const refs = [ref(stuck, "Book the venue for the spring launch before the events team closes bookings"), ref(task, "Wire the hover card to every chip in a thread"), ref(done, "Read the hover docs")];
  const facts = [];
  for (const mode of ["ink", "paper"]) {
    for (const [w, h] of VIEWPORTS) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: w <= 600 });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/p/${project}/t/${discussion.id}` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.th .comp')`, 20_000);
      await wait(1200);
      // The chips drawn where a thread's words are, as wide as its pane: an agent's words, then a member's reference bar.
      await app.run(`(() => { document.querySelectorAll('#hw, #hs').forEach((e) => e.remove()); const c = document.querySelector('.th .comp'); const w = document.createElement('div'); w.id = 'hw'; w.className = 'pz-w'; w.style.cssText = 'padding:12px 16px'; c.before(w); __pillWords.mount(w, { text: ${J(`Working on ${task} while ${stuck} waits; ${done} is done. See ${discussion.id} and ${outcome.id}.`)}, thread: ${J(discussion.id)} }); const s = document.createElement('div'); s.id = 'hs'; s.style.cssText = 'padding:0 16px 12px'; c.before(s); __pillSent.mount(s, "These three", ${J(refs)}); return true; })()`);
      await app.until(`document.querySelector('#hw .ech[data-entity=${stuck}]')?.dataset.state === 'stuck' && document.querySelector('#hs .acb[data-entity=${stuck}]')?.dataset.state === 'stuck'`, 20_000);
      await app.run(`document.querySelector('#hw').scrollIntoView({ block: 'start' })`);
      await wait(300);
      const name = `${mode}-${w}`;
      await app.shot(`${out}/${name}-chips.png`);
      facts.push({
        at: name,
        ...(await app.run(`(() => {
          const vw = document.documentElement.clientWidth;
          const bar = [...document.querySelectorAll('#hs .acb')].map((b) => { const li = b.closest('li').getBoundingClientRect(), s = b.querySelector('.echs'); return { state: b.dataset.state, label: s?.textContent ?? '', labelWhole: !s || s.scrollWidth <= s.clientWidth + 1, inPill: !s || s.getBoundingClientRect().right <= li.right + 0.5, onScreen: li.right <= vw + 0.5 }; });
          return { sideways: document.documentElement.scrollWidth > vw + 1, bar };
        })()`)),
      });
      // The card on each kind, at the widest and the narrowest; the task's at every width.
      const kinds = w === 834 ? [["task", task]] : [["task", task], ["stuck", stuck], ["done", done], ["thread", discussion.id], ["outcome", outcome.id]];
      for (const [kind, id] of kinds) {
        const at = await app.run(`(() => { const e = document.querySelector('#hw .ech[data-entity=${id}]'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
        await app.until(`!!document.querySelector('.ehc[data-open]')`, 5000);
        await wait(700);
        await app.shot(`${out}/${name}-card-${kind}.png`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: h - 4 });
        await wait(400);
      }
    }
  }
  console.log(J(facts, null, 1));
} finally {
  await app.close();
}
