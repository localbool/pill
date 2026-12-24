// Pictures for UI Perf Wave E (UI Quality Gate L2): a project's new discussion whose first message carries a reference
// in place, a listed reference and a comment, opened at once and drawn as sent with its chips over the words while the
// hub has not taken it (its `thread.send_attached` held back); then its copy once taken; then a refusal rolled back to
// the draft, whole, with why. Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink
// (dark) and Paper (light). Each picture's checks (no sideways overflow, the bubble and its chips inside the screen)
// go to <folder>/notes.txt.
// Not a test: each picture is written to <folder>, and with --print also to stdout as a small JPEG between markers.
// Needs target/release/pill-hub.
// CHROME=… node test/with-attached-optimistic-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots/with-attached-optimistic");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
let failed = 0;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { timeout: 30_000 }).toString()).result.map((r) => r.row);

const PENDING = `document.querySelector('.th .me.me-snt[data-pending]')`;
const ON_NEW = `(!location.hash.includes('/t/') && !!document.querySelector('#msg'))`;

/** A picture: the whole page, scaled down. */
async function shot(app, name) {
  const w = await app.run(`innerWidth`);
  const h = await app.run(`innerHeight`);
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 0, y: 0, width: w, height: h, scale: w > 600 ? 0.75 : 1 } });
  const buf = Buffer.from(g.data, "base64");
  writeFileSync(join(out, `${name}.jpg`), buf);
  if (print) console.log(`=== SHOT ${name}.jpg ${buf.length}\n${g.data}\n=== END ${name}.jpg`);
}

/** What a picture is checked for: no sideways scroll, the element and each chip in it inside the screen, its words. */
const look = (sel) => `(() => {
  const m = ${sel};
  const vw = document.documentElement.clientWidth;
  const sideways = document.scrollingElement.scrollWidth > vw + 1;
  if (!m) return { found: false, sideways };
  const r = m.getBoundingClientRect();
  const chips = [...m.querySelectorAll('.ech, .acs.sent li, .anl li')].map((c) => c.getBoundingClientRect());
  const outside = chips.filter((c) => c.left < -0.5 || c.right > vw + 0.5).length;
  const clipped = [...m.querySelectorAll('.acs.sent li, .anl li')].filter((c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflowX === 'visible').length;
  return { found: true, sideways, left: Math.round(r.left), right: Math.round(r.right), vw, inside: r.left >= -0.5 && r.right <= vw + 0.5, chips: chips.length, outside, clipped, raw: /pill-attached|Attached:/.test(m.textContent) };
})()`;
const check = (tag, what, got, ok) => {
  if (!ok) failed++;
  notes.push(`${ok ? "ok  " : "FAIL"} ${tag} ${what}: ${J(got)}`);
};

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    const hive = rows(app.hub, "role").find((r) => r.project_role === "hive" && r.scope?.kind === "project");
    const project = hive.scope.project;
    const threads = rows(app.hub, "thread").filter((t) => t.project === project && t.state !== "archived");
    const inPlace = threads[0];
    const listed = threads.find((t) => t.id !== inPlace.id) ?? inPlace;
    const key = `new:${project}`;
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      const words = `Plan the handoff with [[pill:ref:thread:${inPlace.id}]] and the notes below`;
      const compose = async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
        await app.until(ON_NEW, 20_000);
        if (!(await app.run(`__pill.canvas.refs(${J(key)}).then((r) => r.length)`))) await app.run(`__pill.drafts.ref(${J(key)}, { kind: 'thread', id: ${J(listed.id)}, title: ${J(listed.title || "Referred")} })`);
        if (!(await app.run(`__pill.canvas.notes(${J(key)}).then((n) => n.length)`))) await app.run(`__pill.drafts.note(${J(key)}, 'Keep the retry window under a minute', { path: 'src/billing/retry.ts', line: 42 })`);
        await app.until(`!!document.querySelector('#msg')`);
        await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
        await app.until(`document.querySelectorAll('#msg .ich').length === 1`, 10_000);
        await app.run(`document.activeElement?.blur(); true`);
      };

      // 1. Opened at once, its message held back: the bubble with the chip in place, the listed reference, the comment.
      await compose();
      await app.run(`(() => {
        const p = __pill.the();
        window.__wasSend ??= p.send.bind(p);
        window.__held = [];
        p.send = (n, a, o) => {
          if (n !== 'thread.send_attached') return window.__wasSend(n, a, o);
          let done;
          const answer = new Promise((r) => (done = r));
          window.__held.push(() => window.__wasSend(n, a, o).answer.then(done));
          return { id: p.newId('cmd_'), answer };
        };
        return true;
      })()`);
      await app.run(`document.querySelector('.comp').requestSubmit(); true`);
      await app.until(`location.hash.includes('/t/') && !!${PENDING}`, 5_000);
      await wait(700);
      await shot(app, `${tag}-1-opened-pending`);
      const pend = await app.run(look(PENDING));
      check(tag, "pending bubble", pend, pend.found && !pend.sideways && pend.inside && pend.outside === 0 && pend.clipped === 0 && !pend.raw && pend.chips >= 3);

      // 2. Taken: the hub's copy in its place, drawn once.
      await app.run(`(() => { __pill.the().send = window.__wasSend; window.__held.forEach((go) => go()); return true; })()`);
      const settled = await app.until(`!${PENDING}`, 30_000).then(() => true, () => false);
      await wait(1_200);
      await shot(app, `${tag}-2-landed`);
      const copies = await app.run(`[...document.querySelectorAll('.th .me:not([data-pending])')].filter((m) => m.textContent.includes('Plan the handoff')).length`);
      check(tag, "bubble let go of for its copy", { settled }, settled);
      const landed = await app.run(look(`[...document.querySelectorAll('.th .me')].reverse().find((m) => m.textContent.includes('Plan the handoff'))`));
      check(tag, "landed (drawn once)", { copies, ...landed }, copies === 1 && landed.found && !landed.sideways && landed.inside && landed.outside === 0);

      // 3. Refused: back on the draft, whole (words, the chip in place, the listed reference, the comment), with why.
      await compose();
      await app.run(`(() => {
        const p = __pill.the();
        p.send = (n, a, o) => n === 'thread.send_attached' ? { id: p.newId('cmd_'), answer: new Promise((r) => setTimeout(() => r({ ok: false, reason: 'that comment is too long' }), 400)) } : window.__wasSend(n, a, o);
        return true;
      })()`);
      await app.run(`document.querySelector('.comp').requestSubmit(); true`);
      await app.until(`location.hash.includes('/t/')`, 5_000);
      await app.until(ON_NEW, 10_000);
      await app.until(`(document.querySelector('.cmp .cmpw[data-refused]')?.textContent.trim() ?? '') === 'That comment is too long'`, 10_000);
      await wait(600);
      await shot(app, `${tag}-3-refused-rolled-back`);
      const back = await app.run(`(() => ({ msg: document.querySelector('#msg')?.value ?? '', chips: document.querySelectorAll('#msg .ich').length, sideways: document.scrollingElement.scrollWidth > document.documentElement.clientWidth + 1 }))()`);
      const draft = { ...back, refs: await app.run(`__pill.canvas.refs(${J(key)}).then((r) => r.length)`), notes: await app.run(`__pill.canvas.notes(${J(key)}).then((n) => n.length)`) };
      check(tag, "rolled back", draft, draft.msg.trim() === words && draft.chips === 1 && draft.refs === 1 && draft.notes === 1 && !draft.sideways);
      // Leave the draft empty for the next mode: sent for real.
      await app.run(`(() => { __pill.the().send = window.__wasSend; return true; })()`);
      await app.run(`document.querySelector('.comp').requestSubmit(); true`);
      await app.until(`location.hash.includes('/t/')`, 5_000);
      await wait(800);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n`);
console.log(notes.join("\n"));
console.log(`shots: ${failed ? `${failed} FAIL` : "all ok"} -> ${out}`);
process.exit(failed ? 1 : 0);
