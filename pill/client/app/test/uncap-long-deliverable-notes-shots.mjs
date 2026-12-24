// Layer 2 pictures for deliverable notes of any length (#37386, the 4-layer UI gate): a Markdown deliverable with
// Notes open (desktop 1440x900 with a mouse, tablet 834x1194 with a finger, a phone's Full screen 390x844 with a
// finger), Dark and Light, holding a sent note and a reply each of many paragraphs past 25,000 characters with long
// unbroken links, a long draft, and 25,000+ characters typed in Add a note. Each picture's facts are checked: the
// field bounded with its own scroll, nothing past the rail's width or the page's.
//
// Not a test: a state that does not draw is still shot, and named in manifest.json with what was missing; the run
// exits 1 when anything was.
//
//   CHROME=… node test/uncap-long-deliverable-notes-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COARSE_FLAGS, harness } from "./deliverables-voice-harness.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "uncap-long-deliverable-notes-shots");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEVICES = [
  { name: "desktop-1440x900", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
  { name: "tablet-834x1194-coarse", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
  { name: "phone-390x844-coarse", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
];
const MODES = [
  { name: "dark", mode: "ink", theme: "dark" },
  { name: "light", mode: "paper", theme: "light" },
];

const LONG = (tag, n = 160) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i} (${tag}): make the risks header bolder, move the pricing table above the timeline, and check https://example.com/${tag}/${"x".repeat(48)}/${i}.`).join("\n\n");

const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AGENT = { kind: "thread", thread: T };
const ME = { kind: "member", member: "mem_1" };
const row = (id, over) => ({ id, deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, author: ME, status: "open", remap_state: "exact", created_at: 1, updated_at: 1, ...over });
const NOTES = [
  row("dnt_1", { body: LONG("sent"), batch_state: "sent", sent_at: 1, replies: [{ author: AGENT, body: LONG("reply", 60), at: 2 }] }),
  row("dnt_2", { body: "Check the totals against the ledger before Friday.", author: AGENT, batch_state: "sent", sent_at: 1 }),
  row("dnt_3", { body: LONG("draft", 40), batch_state: "draft", created_at: 4 }),
];
const TYPED = LONG("typed");
if (TYPED.length <= 25_000 || NOTES[0].body.length <= 25_000) throw new Error("the long words are not long enough");

const manifest = [];
let missed = 0;
const h = await harness({ img: process.env.IMG === "1" });
let page = h.page;
let coarse = false;
try {
  for (const device of DEVICES) {
    if (device.touch !== coarse) {
      page = await h.open(device.touch ? COARSE_FLAGS : []);
      coarse = device.touch;
    }
    await page.emulate(device);
    for (const mode of MODES) {
      await page.run(`(document.documentElement.dataset.mode = ${J(mode.mode)}, true)`);
      const missing = [];
      await page.run(`(window.__m?.dispose(), window.__m = __t.mount(${J({ placement: device.placement, thread: T, steer: true, notesOpen: true, real: true, theme: mode.theme, notes: NOTES })}), true)`);
      await page.until(`!!__q('.dlv-note[data-note="dnt_1"] .dlv-note-body')`, 20_000).catch(() => missing.push("the long note"));
      // The long sent note and its reply, read whole and wrapped.
      const read = await page.run(`(() => { const n = __q('.dlv-note[data-note="dnt_1"]'); const b = n?.querySelector('.dlv-note-body'); const rail = __q('.dlv-notes'); return { whole: !!b && b.textContent.includes('Paragraph 159 (sent)'), reply: !!n && n.textContent.includes('Paragraph 59 (reply)'), wraps: !!b && b.scrollWidth <= b.clientWidth + 1, rail: !!rail && rail.scrollWidth <= rail.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
      for (const [k, v] of Object.entries(read)) if (!v) missing.push(`note ${k}`);
      await page.run(`(__q('.dlv-notes-scroll')?.scrollTo(0, 0), true)`);
      await sleep(300);
      const rest = `${device.name}-${mode.name}`;
      await page.shot(join(out, `deliverable-long-notes-${rest}.png`));
      manifest.push({ name: `deliverable-long-notes-${rest}.png`, device: device.name, mode: mode.name, facts: read });

      // 25,000+ characters typed in Add a note: bounded, its own scroll, Add note in reach.
      const typed = await page.run(`(() => {
        const t = [...window.__m.el.querySelectorAll('textarea.dlv-input')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Add a note'));
        if (!t) return null;
        t.scrollIntoView({ block: 'center' });
        t.focus();
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        set.call(t, ${J(TYPED)});
        t.dispatchEvent(new InputEvent('input', { bubbles: true }));
        return true;
      })()`);
      if (!typed) missing.push("Add a note field");
      await sleep(400);
      const field = await page.run(`(() => {
        const t = [...window.__m.el.querySelectorAll('textarea.dlv-input')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Add a note'));
        if (!t) return null;
        t.scrollTop = t.scrollHeight;
        const r = t.getBoundingClientRect();
        const add = t.closest('form')?.querySelector('button[type=submit]');
        add?.scrollIntoView({ block: 'nearest' });
        const a = add?.getBoundingClientRect();
        return { length: t.value.length, scrolls: t.scrollHeight > t.clientHeight + 1, bounded: r.height <= Math.max(360, innerHeight * 0.5), wide: t.scrollWidth <= t.clientWidth + 1, add: !!add && !add.disabled && a.bottom <= innerHeight + 1 && a.top >= 0, page: document.documentElement.scrollWidth <= innerWidth + 1 };
      })()`);
      if (!field) missing.push("typed field");
      else for (const [k, v] of Object.entries(field)) if (k !== "length" && !v) missing.push(`typed ${k}`);
      await page.run(`([...window.__m.el.querySelectorAll('textarea.dlv-input')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Add a note'))?.scrollIntoView({ block: 'center' }), true)`);
      await sleep(200);
      await page.shot(join(out, `deliverable-long-note-typed-${rest}.png`));
      manifest.push({ name: `deliverable-long-note-typed-${rest}.png`, device: device.name, mode: mode.name, facts: field, missing });
      if (missing.length) missed++;
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest.map((m) => ({ name: m.name, missing: m.missing ?? [], facts: m.facts }))));
  await h.close();
}
process.exit(missed ? 1 : 0);
