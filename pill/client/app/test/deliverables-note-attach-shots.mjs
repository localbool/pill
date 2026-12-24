// Layer 2 pictures for files and references on a deliverable's notes and the composer's live waveform dictation in
// Notes (the 4-layer UI gate, `engineering/ui-quality-gate`): a Markdown deliverable in the Side Panel beside a thread
// (desktop 1440 by 900, a mouse) and Expanded (desktop 1440 by 900; iPad 834 by 1194 and 1194 by 834 with a finger),
// and in a phone's Full screen with Notes as its sheet (390 by 844, a finger), Dark and Light:
//
//   - attach-compose-<device>-<mode>:  Add a note with words, Attach and the mic, an uploaded picture's chip (its own
//                                      preview), a file's chip and a reference's chip;
//   - attach-wave-<device>-<mode>:     the same field taken over by the live waveform bar while its mic records;
//   - attach-notes-<device>-<mode>:    a draft and a waiting reply, a sent note and its replies, carrying files (a
//                                      picture's preview, a file's pill) and references, with the Dictated mark.
//
// Not a test: a state that does not draw is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… [IMG=1] [DEVICES=panel,desktop,tablet,tablet-land,phone] [MODES=dark,light] node test/deliverables-note-attach-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COARSE_FLAGS, harness } from "./deliverables-note-attach-harness.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "test/shots-out/deliverable-note-attach");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = pick(process.env.DEVICES);
const ONLY_MODES = pick(process.env.MODES);

const DEVICES = [
  { name: "panel", width: 1440, height: 900, touch: false, mobile: false, placement: "panel", side: 420 },
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
  { name: "tablet-land", width: 1194, height: 834, touch: true, mobile: false, placement: "fullpage" },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
].filter((d) => !ONLY_DEVICES || ONLY_DEVICES.has(d.name));
const MODES = [
  { name: "dark", mode: "ink", theme: "dark" },
  { name: "light", mode: "paper", theme: "light" },
].filter((m) => !ONLY_MODES || ONLY_MODES.has(m.name));

const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AGENT = { kind: "thread", thread: T };
const ME = { kind: "member", member: "mem_1" };
const STORED = [
  { id: "att_img", name: "totals-q4.png", mime: "image/png", size: 48_000 },
  { id: "att_pdf", name: "ledger-q4-reconciliation.pdf", mime: "application/pdf", size: 182_000 },
  { id: "att_csv", name: "suppliers.csv", mime: "text/csv", size: 6_400 },
];
const REFS = [
  { kind: "item", id: "itm_01ARZ3NDEKTSV4RRFFQ69G5FB1", title: "Reconcile the ledger totals", read_with: ["item_read"] },
  { kind: "outcome", id: "out_01ARZ3NDEKTSV4RRFFQ69G5FB0", title: "Close Q4 books", read_with: ["outcome_read"] },
];
/** Now, at the shot: the fixture's times are minutes ago, so its tokens read as a member would see them. */
const NOW = Date.now();
const ago = (minutes) => NOW - minutes * 60_000;
const n = (id, over) => ({ id, deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, body: "", author: ME, batch_state: "draft", status: "open", remap_state: "exact", created_at: ago(14), updated_at: ago(14), ...over });
const NOTES = [
  n("dnt_1", { body: "Totals now match the ledger; screenshot and the reconciliation attached.", author: AGENT, batch_state: "sent", sent_at: ago(12), files: ["att_img", "att_pdf"], stored: STORED.slice(0, 2), refs: [REFS[0]], replies: [
    { author: ME, body: "Round the tax line to whole dollars.", at: ago(5), voice: true, files: ["att_csv"], stored: [STORED[2]], refs: [REFS[1]] },
  ] }),
  n("dnt_2", { body: "Tighten the risks section.", voice: true, files: ["att_img"], stored: [STORED[0]], refs: [REFS[1]], created_at: ago(3) }),
  n("dnt_3", { body: "", files: ["att_pdf"], stored: [STORED[1]], created_at: ago(2) }),
];

const manifest = [];
const h = await harness({ img: process.env.IMG === "1" });
let page = h.page;
let coarse = false;
const rect = (sel) => page.run(`(() => { const e = __q(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; })()`);
const settle = () => page.until(`(() => { const n = __q(".dlv-notes"); return !n || !n.getAnimations({ subtree: true }).some((a) => a.playState === "running"); })()`, 5000).catch(() => {});
try {
  for (const device of DEVICES) {
    if (device.touch !== coarse) {
      page = await h.open(device.touch ? COARSE_FLAGS : []);
      coarse = device.touch;
    }
    await page.emulate(device);
    for (const mode of MODES) {
      await page.run(`(document.documentElement.dataset.mode = ${J(mode.mode)}, true)`);
      const base = { placement: device.placement, side: device.side, thread: T, notesOpen: true, real: true, theme: mode.theme };

      // 1. Composing: words, Attach and the mic, a picture's chip, a file's chip, a reference's chip.
      const missing = [];
      await page.run(`(__t.clearReplies("del_v"), window.__m?.dispose(), __t.up.auto = true, window.__m = __t.mount(${J({ ...base, notes: [NOTES[0]] })}), true)`);
      await page.until(`!!__q(".dlv-notes-field .dlv-att-clip")`, 20_000).catch(() => missing.push("attach"));
      await page.until(`!!__q(".dla-md, .dla-doc, article")`, 20_000).catch(() => missing.push("markdown"));
      await settle();
      await page.run(`(() => { const f = __q(".dlv-notes-field textarea"); f.focus(); f.value = "Totals look right now; see the screenshot and the ledger task."; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`).catch(() => missing.push("field"));
      await page.run(`(async () => __t.drop(".dlv-notes-field", { files: [await __t.pngFile("totals-q4.png"), __t.textFile("ledger-q4-reconciliation.pdf")] }))()`).catch(() => missing.push("drop"));
      await page.run(`(async () => __t.drop(".dlv-notes-field", { ref: { kind: "item", id: "itm_01ARZ3NDEKTSV4RRFFQ69G5FB1", title: "Reconcile the ledger totals" } }))()`).catch(() => missing.push("ref"));
      await page.until(`__qa(".dlv-notes-field .dlv-att-f[data-state=done], .dlv-notes-field .dlv-att-ref").length === 3`, 5000).catch(() => missing.push("chips"));
      await page.run(`(__q(".dlv-notes-field").scrollIntoView({ block: "nearest" }), document.activeElement?.blur?.(), true)`);
      await sleep(400);
      const facts = await page.run(`(() => {
        const r = (sel) => { const e = __q(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
        return { coarse: matchMedia("(pointer: coarse)").matches, field: r(".dlv-notes-field"), clip: r(".dlv-notes-field .dlv-att-clip"), mic: r(".dlv-notes-field [data-mic] > button:last-child"), chips: __qa(".dlv-notes-field .dlv-att-f").map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }), add: r(".dlv-notes-field button[type=submit]"), overflow: document.documentElement.scrollWidth > innerWidth };
      })()`);
      const compose = `attach-compose-${device.name}-${mode.name}.png`;
      await page.shot(join(out, compose));
      manifest.push({ name: compose, device: device.name, mode: mode.name, missing: [...missing], facts });

      // 2. The live waveform bar over the same field.
      const miss2 = [];
      const mic = await page.run(`__q(".dlv-notes-field [data-mic]")?.dataset.mic ?? null`);
      if (mic) {
        await page.run(`(__t.standInLevels("demo"), __t.stage("recording", ${J(mic)}, { since: Date.now() - 7000 }), true)`);
        await page.until(`__q(".dlv-notes-field").classList.contains("vcb-rec") && !!__q(".dlv-notes-field .vcb")`).catch(() => miss2.push("bar"));
      } else miss2.push("mic");
      await sleep(700);
      const wave = `attach-wave-${device.name}-${mode.name}.png`;
      await page.shot(join(out, wave));
      manifest.push({ name: wave, device: device.name, mode: mode.name, missing: miss2, facts: { field: await rect(".dlv-notes-field"), bar: await rect(".dlv-notes-field .vcb") } });
      await page.run(`(__t.cancel(), __t.standInLevels(null), true)`);

      // 3. Notes carrying files and references: a draft, a draft with no words, a reply waiting, a sent note and its reply.
      const miss3 = [];
      await page.run(`(__t.queueReply("del_v", "dnt_1", "Done, matched.", true, false, { files: ["att_csv"], stored: [${J(STORED[2])}], refs: [{ kind: "outcome", id: "out_01ARZ3NDEKTSV4RRFFQ69G5FB0", title: "Close Q4 books" }] }), true)`);
      await page.run(`(window.__m?.dispose(), window.__m = __t.mount(${J({ ...base, notes: NOTES })}), true)`);
      await page.until(`__qa(".dlv-att-saved").length >= 4`, 20_000).catch(() => miss3.push("saved"));
      await settle();
      // A sheet (the Side Panel's, a phone's) stands at its half: raised whole, so the list shows what it carries.
      const handle = await page.run(`(() => { const b = __q(".dlv-sheet-handle"); return !!b && b.getClientRects().length > 0 && b.getAttribute("aria-label") === "Expand notes"; })()`);
      if (handle) {
        await page.run(`(__q(".dlv-sheet-handle").click(), true)`);
        await settle();
      }
      await page.run(`(__q('.dlv-note[data-note="dnt_1"]:not([data-reply])')?.scrollIntoView({ block: "start" }), true)`);
      await sleep(500);
      const notesShot = `attach-notes-${device.name}-${mode.name}.png`;
      await page.shot(join(out, notesShot));
      manifest.push({ name: notesShot, device: device.name, mode: mode.name, missing: miss3, facts: { saved: await page.run(`__qa(".dlv-att-saved").length`), thumbs: await page.run(`__qa(".dlv-att-saved img.dlv-att-th").length`), dictated: await page.run(`__qa(".me-dict, .qdict").length`), overflow: await page.run(`document.documentElement.scrollWidth > innerWidth`) } });
      // And the rest of the list, scrolled to its end (the drafts and the reply that waits).
      await page.run(`(__q('.dlv-ready')?.scrollIntoView({ block: "start" }), true)`);
      await sleep(400);
      const readyShot = `attach-ready-${device.name}-${mode.name}.png`;
      await page.shot(join(out, readyShot));
      manifest.push({ name: readyShot, device: device.name, mode: mode.name, missing: [] });
      await page.run(`(__t.clearReplies("del_v"), true)`);
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest.map((m) => ({ name: m.name, missing: m.missing }))));
  await h.close();
}
