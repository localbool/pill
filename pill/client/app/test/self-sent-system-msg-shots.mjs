#!/usr/bin/env node
// Pictures of a thread that sent itself messages (UI Quality Gate L2/L3; spec waves/active #38572): the member's own
// message as their bubble (right), what the thread sent itself as a quiet system row "Sent by this thread" (folded),
// and one it sent with `thread_send_attached`, opened: its words, then its chips, never the raw `pill-attached` JSON.
// The folded one is told as a hub before #38572 told it (from the thread itself), the opened one as the hub tells it now
// (`from: system`, "Sent by this thread"), so both ways a transcript holds them are drawn. Desktop 1440x900 (mouse),
// tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). Not a test: what each
// picture measured (each row's side and summary, the open body's chips, any raw block, any overflow) goes to notes.txt.
//
//   CHROME=/path/to/chrome node test/self-sent-system-msg-shots.mjs [<folder>]   (default test-results/self-sent-system-msg)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? process.env.SHOTS_OUT ?? join(HERE, "../test-results/self-sent-system-msg"));
mkdirSync(out, { recursive: true });
const notes = [];
const failures = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const SELF_SENT = "Sent by this thread";
const BATCH = "Stage batch 2/3: carry on with the next twelve files, then run the checks before the last batch.";
const WORDS = "Batch 3/3: finish the last nine files against the plan, then open the review.";
const attachedText = (words) =>
  `${words}\n\nAttached:\n- Task: Batch the settings migration\n- migration-plan.md\n\n\`\`\`pill-attached\n${J({
    v: 1,
    refs: [{ kind: "task", id: "itm_01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "Batch the settings migration" }],
    files: [{ path: "/srv/work/docs/migration-plan.md", name: "migration-plan.md" }],
  })}\n\`\`\``;

/** Each row as drawn: its kind, side, summary; the open system row's body: chips, raw block text, overflow. */
const measure = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const msgs = document.querySelector('.th .msgs');
  const m = msgs ? box(msgs) : null;
  const rows = [...document.querySelectorAll('.th .msgs > :is(.me, .sys)')].map((r) => {
    const b = box(r);
    const bubble = r.querySelector('.bub, .bubble, .me-b') ?? r;
    const bb = box(bubble);
    return {
      kind: r.classList.contains('sys') ? 'sys' : 'me',
      summary: r.querySelector('.sys-sum')?.textContent.trim() ?? null,
      open: r.hasAttribute('data-open'),
      left: m ? Math.round(bb.left - m.left) : null, right: m ? Math.round(m.right - bb.right) : null, w: Math.round(b.width),
    };
  });
  const opened = [...document.querySelectorAll('.th .msgs > .sys[data-open] .sys-body')].map((body) => ({
    text: body.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160),
    chips: body.querySelectorAll('a, button, .chip, [class*="chip"]').length,
    raw: /pill-attached|\\{"v":1|Attached:/.test(body.textContent),
    overflowX: body.scrollWidth - body.clientWidth,
    outside: [...body.querySelectorAll('*')].filter((e) => { const r = box(e); return r.width > 0 && m && (r.right > m.right + 0.5 || r.left < m.left - 0.5); }).length,
  }));
  const doc = document.scrollingElement;
  return { rows, opened, pageOverflowX: doc.scrollWidth - doc.clientWidth };
})()`;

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
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Settings migration", harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const id = made.output.row.id;
    const memberId = await app.run(`__pill.the().status.member`);
    if (!/^mem_/.test(memberId ?? "")) throw new Error(`no member id: ${J(memberId)}`);
    const member = { kind: "member", member: memberId };
    const say = async (entries) => {
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread: id, entries }) }).then((r) => r.json());
      if (!said.ok) throw new Error(J(said));
      await wait(900);
    };
    await say([
      { kind: "message", from: member, text: "Split the settings migration into three batches and keep going on your own between them." },
      { kind: "action", label: "Read 31 files", state: "done" },
      { kind: "text", text: "Batch 1/3 is done: ten files moved, checks green. I queued the next batch for myself." },
    ]);
    // As a hub before #38572 told it: from the thread itself.
    await say([
      { kind: "message", from: { kind: "thread", thread: id }, text: BATCH },
      { kind: "action", label: "Edited 12 files", state: "done" },
      { kind: "text", text: "Batch 2/3 is done. The last batch goes with the plan attached." },
    ]);
    // As the hub tells it now: the system's, "Sent by this thread", with a `thread_send_attached` block.
    await say([
      { kind: "message", from: { kind: "system", summary: SELF_SENT }, text: attachedText(WORDS) },
      { kind: "action", label: "Edited 9 files", state: "done" },
      { kind: "text", text: "All three batches are done and the review is open." },
    ]);
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`[...document.querySelectorAll('.th .msgs > .sys .sys-sum')].filter((s) => s.textContent.trim() === ${J(SELF_SENT)}).length === 2`, 20_000);
      await wait(700);
      // The attached one opened: its words and chips under its line.
      await app.run(`(() => { const rows = [...document.querySelectorAll('.th .msgs > .sys')].filter((r) => r.querySelector('.sys-sum')?.textContent.trim() === ${J(SELF_SENT)}); rows[rows.length - 1].querySelector('button.fold.sys-btn').click(); return true; })()`);
      await app.until(`!!document.querySelector('.th .msgs > .sys[data-open] .sys-body')`, 10_000);
      await wait(500);
      await app.run(`(document.querySelector('.th .msgs > .me').scrollIntoView({ block: 'start' }), true)`);
      await wait(500);
      const m = await app.run(measure);
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.shot(join(out, `${name}.png`));
      notes.push(`${name}: ${J(m)}`);
      // Where the screen is too short to hold all three, a second picture with the opened row whole.
      const cut = await app.run(`(() => { const r = document.querySelector('.th .msgs > .sys[data-open]').getBoundingClientRect(); return r.bottom > innerHeight || r.top < 0; })()`);
      if (cut) {
        await app.run(`(document.querySelector('.th .msgs > .sys[data-open]').scrollIntoView({ block: 'center' }), true)`);
        await wait(500);
        await app.shot(join(out, `${name}-open.png`));
      }
      const self = m.rows.filter((r) => r.kind === "sys" && r.summary === SELF_SENT);
      const bad = [];
      if (!m.rows.some((r) => r.kind === "me")) bad.push("no member bubble");
      if (self.length !== 2) bad.push(`self-sent rows: ${self.length}`);
      if (m.opened.length !== 1) bad.push(`opened: ${m.opened.length}`);
      for (const o of m.opened) {
        if (o.raw) bad.push("raw pill-attached block shown");
        if (o.overflowX > 1 || o.outside > 0) bad.push(`overflow ${o.overflowX}/${o.outside}`);
      }
      if (m.pageOverflowX > 1) bad.push(`page overflow ${m.pageOverflowX}`);
      if (bad.length) failures.push(`${name}: ${bad.join("; ")}`);
    }
  } catch (e) {
    failures.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), [...notes, ...failures.map((f) => `FAIL ${f}`)].join("\n") + "\n");
console.log(notes.join("\n"));
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
