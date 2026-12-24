// Layer 2 pictures for deliverable voice notes (Deliverables spec Open point 12; the 4-layer UI gate,
// `engineering/ui-quality-gate`): a Markdown deliverable Expanded (desktop 1440 by 900 with a mouse, tablet 834 by 1194
// with a finger) and in a phone's Full screen (390 by 844, a finger), Dark and Light, with Notes open on a sent note, a
// draft and the edits line, and under it the tray (what waits, and its one send: the surface has no field at its foot,
// `#38561`), each Notes field with the app's mic; and beside a thread in the Side Panel (`panel`, 420px wide at 1440,
// Notes a sheet):
//
//   - voice-<device>-<mode>:             at rest: the mic beside Add note;
//   - voice-rec-<device>-<mode>:         a reply open under the sent note, its mic recording (timer, ×, stop), the new
//                                        note's words just dictated in;
//   - voice-said-<reply|add>-<device>-<mode>: the mic's status (why nothing came) on the reply's mic and Add note's,
//                                        inside Notes;
//   - voice-compose-<device>-<mode>:     a reply and a draft's edit open together, on their notes' text rail (round 2);
//   - voice-said-typed-<device>-<mode>:  Add note's status put away as the member types in its field (m1);
//   - voice-esc-<device>-<mode>:         Escape pressed while Add note's mic records: the recording cancelled, the words
//                                        typed kept, Notes still open (M3);
//   - voice-sel[-rec]-phone-<mode>:      the phone's new note with a selection chip on its own row, at rest and recording.
//
// Not a test: a state that does not draw is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… [IMG=1] [DEVICES=desktop,tablet,phone] [MODES=dark,light] node test/deliverables-voice-notes-shots.mjs <folder>
//
// IMG=1 also prints each picture as a WebP on a line of its own (`IMG:<name>.webp:<sha12>:<base64>`), to carry it off a
// sandbox that is thrown away, in its job's output.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COARSE_FLAGS, harness } from "./deliverables-voice-harness.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "voice-notes-shots");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = pick(process.env.DEVICES);
const ONLY_MODES = pick(process.env.MODES);

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
  { name: "panel", width: 1440, height: 900, touch: false, mobile: false, placement: "panel", side: 420 },
].filter((d) => !ONLY_DEVICES || ONLY_DEVICES.has(d.name));
const MODES = [
  { name: "dark", mode: "ink", theme: "dark" },
  { name: "light", mode: "paper", theme: "light" },
].filter((m) => !ONLY_MODES || ONLY_MODES.has(m.name));

const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AGENT = { kind: "thread", thread: T };
const ME = { kind: "member", member: "mem_1" };
const NOTES = [
  { id: "dnt_1", deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, body: "Check the totals against the ledger before Friday.", author: AGENT, batch_state: "sent", sent_at: 1, status: "open", remap_state: "exact", created_at: 1, updated_at: 1 },
  { id: "dnt_2", deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, body: "Tighten the risks section.", author: ME, batch_state: "draft", status: "open", remap_state: "exact", created_at: 2, updated_at: 2 },
];

const manifest = [];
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
      const base = { placement: device.placement, side: device.side, thread: T, notesOpen: true, edits: true, real: true, theme: mode.theme, notes: NOTES };
      const missing = [];
      // At rest.
      await page.run(`(window.__m?.dispose(), window.__m = __t.mount(${J(base)}), true)`);
      await page.until(`!!__q(".dlv-notes-field [data-mic]")`, 20_000).catch(() => missing.push("mics"));
      await page.until(`!!__q(".dla-md, .dla-doc, article")`, 20_000).catch(() => missing.push("markdown"));
      await sleep(400);
      const facts = await page.run(`(() => {
        const r = (sel) => { const e = __q(sel); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
        return { coarse: matchMedia("(pointer: coarse)").matches, noteMic: r(".dlv-notes-field [data-mic] > button:last-child"), noteInput: r(".dlv-notes-field textarea"), addNote: r(".dlv-notes-field button[type=submit]"), tray: r(".dlv-tray-foot"), traySend: r(".dlv-tray-foot .dlv-btn.is-primary") };
      })()`);
      const name = `voice-${device.name}-${mode.name}.png`;
      await page.shot(join(out, name));
      manifest.push({ name, device: device.name, mode: mode.name, missing, facts });

      // Recording into a reply, the new note's words just dictated in.
      await page.run(`(__btn("Reply")?.click(), true)`);
      await page.until(`!!__q('.dlv-note[data-note="dnt_1"] form [data-mic]')`).catch(() => missing.push("reply"));
      const addMic = await page.run(`__q(".dlv-notes-field [data-mic]")?.dataset.mic ?? null`);
      if (addMic) {
        await page.run(`(() => { const f = __q(".dlv-notes-field textarea"); f.value = "Tighten"; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
        await page.run(`(__t.stage("recording", ${J(addMic)}), __t.stage(null, ${J(addMic)}, { text: "the totals before Friday" }), true)`);
      }
      const replyMic = await page.run(`__q('.dlv-note[data-note="dnt_1"] form [data-mic]')?.dataset.mic ?? null`);
      if (replyMic) {
        await page.run(`(__t.standInLevels("demo"), __t.stage("recording", ${J(replyMic)}, { since: Date.now() - 7000 }), true)`);
        await page.until(`!!__q('.dlv-note[data-note="dnt_1"] form .vb.on')`).catch(() => missing.push("recording"));
        await page.run(`(__q('.dlv-note[data-note="dnt_1"] form').scrollIntoView({ block: "nearest" }), true)`);
      }
      await sleep(500);
      const rec = `voice-rec-${device.name}-${mode.name}.png`;
      await page.shot(join(out, rec));
      manifest.push({ name: rec, device: device.name, mode: mode.name, missing: [...missing], note: await page.run(`__q(".dlv-notes-field textarea")?.value ?? null`) });
      await page.run(`(__t.cancel(), __t.standInLevels(null), true)`);

      // The mic's status, why nothing came: on the reply's mic (at the start of its row) and on Add note's.
      const rect = (sel) => page.run(`(() => { const e = __q(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; })()`);
      for (const [tag, scope] of [
        ["reply", '.dlv-note[data-note="dnt_1"] form'],
        ["add", ".dlv-notes-field"],
      ]) {
        const miss = [];
        const id = await page.run(`__q(${J(scope)})?.querySelector("[data-mic]")?.dataset.mic ?? null`);
        if (!id) miss.push(tag);
        else {
          await page.run(`(__q(${J(scope)}).scrollIntoView({ block: "center" }), __t.stage(null, ${J(id)}, { said: "No microphone access" }), true)`);
          await page.until(`!!__q(${J(`${scope} .vbw`)})`).catch(() => miss.push("status"));
        }
        await sleep(300);
        const said = `voice-said-${tag}-${device.name}-${mode.name}.png`;
        await page.shot(join(out, said));
        manifest.push({ name: said, device: device.name, mode: mode.name, missing: miss, facts: { status: await rect(`${scope} .vbw`), notes: await rect(".dlv-notes") } });
        if (id) await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}), true)`);
      }

      // Round 2: the reply (open since the recording) and the draft's edit, both composers at rest on the text rail.
      {
        const miss = [];
        await page.run(`(__q('.dlv-note[data-note="dnt_2"] .dlv-row-actions .dlv-link')?.click(), true)`);
        await page.until(`!!__q('.dlv-note[data-note="dnt_2"] .dlv-edit-compose') && !!__q('.dlv-note[data-note="dnt_1"] form.dlv-reply-compose')`).catch(() => miss.push("composers"));
        await page.run(`(__q('.dlv-note[data-note="dnt_1"] form.dlv-reply-compose')?.scrollIntoView({ block: "center" }), true)`);
        await sleep(400);
        const compose = `voice-compose-${device.name}-${mode.name}.png`;
        await page.shot(join(out, compose));
        manifest.push({ name: compose, device: device.name, mode: mode.name, missing: miss, facts: { reply: await rect('.dlv-note[data-note="dnt_1"] form.dlv-reply-compose'), edit: await rect('.dlv-note[data-note="dnt_2"] .dlv-edit-compose'), body: await rect('.dlv-note[data-note="dnt_1"] > .dlv-note-body') } });
        await page.run(`([...(__q('.dlv-note[data-note="dnt_2"] .dlv-edit-compose')?.querySelectorAll(".dlv-link") ?? [])].find((b) => b.textContent.trim() === "Cancel")?.click(), true)`);
      }

      // m1: Add note's status, then words typed in its field: the status goes, the words never under it.
      {
        const miss = [];
        const scope = ".dlv-notes-field";
        const id = await page.run(`__q(${J(scope)})?.querySelector("[data-mic]")?.dataset.mic ?? null`);
        if (!id) miss.push("add");
        else {
          await page.run(`(__q(${J(scope)}).scrollIntoView({ block: "center" }), __t.stage(null, ${J(id)}, { said: "No microphone access" }), true)`);
          await page.until(`!!__q(${J(`${scope} .vbw`)})`).catch(() => miss.push("status"));
          await page.run(`(() => { const f = __q(${J(`${scope} textarea`)}); f.focus(); f.value = "Tighten the totals before Friday"; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
          await page.until(`!__q(${J(`${scope} .vbw`)})`, 3000).catch(() => miss.push("status still shown after typing"));
        }
        await sleep(300);
        const typed = `voice-said-typed-${device.name}-${mode.name}.png`;
        await page.shot(join(out, typed));
        manifest.push({ name: typed, device: device.name, mode: mode.name, missing: miss, facts: { status: await rect(`${scope} .vbw`), input: await rect(`${scope} textarea`) } });

        // M3: recording into Add note, then Escape from its field: the recording goes, the words and Notes stay.
        const esc = [];
        if (id) {
          await page.run(`(__t.standInLevels("demo"), __t.stage("recording", ${J(id)}, { since: Date.now() - 3000 }), true)`);
          await page.until(`!!__q(${J(`${scope} .vb.on`)})`).catch(() => esc.push("recording"));
          const taken = await page.run(`(() => { const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }); __q(${J(`${scope} textarea`)}).dispatchEvent(e); return e.defaultPrevented; })()`);
          if (!taken) esc.push("Escape not taken");
          await page.until(`!__q(${J(`${scope} .vb.on`)})`, 3000).catch(() => esc.push("still recording"));
          await page.run(`(__t.standInLevels(null), true)`);
        }
        await sleep(300);
        const escName = `voice-esc-${device.name}-${mode.name}.png`;
        await page.shot(join(out, escName));
        manifest.push({ name: escName, device: device.name, mode: mode.name, missing: esc, facts: { words: await page.run(`__q(${J(`${scope} textarea`)})?.value ?? null`), notesOpen: await page.run(`!!__q(".dlv-notes")`) } });
      }

      // The phone's new note with a selection: the chip on a row of its own, at rest and recording.
      if (device.name === "phone") {
        await page.run(`(window.__m?.dispose(), window.__m = __t.mount(${J({ ...base, real: false, notes: [] })}), true)`);
        const miss = [];
        await page.until(`!!__q(".dlv-notes-field [data-mic]") && typeof __select === "function"`).catch(() => miss.push("note field"));
        await page.run(`(window.__select?.({ kind: "cells", sheet_name: "Sales", range: "B3:D12" }), true)`);
        await page.until(`!!__q(".dlv-notes-field .dlv-target[data-anchor=cells]")`).catch(() => miss.push("selection"));
        await sleep(300);
        const facts = async () => ({ chip: await rect(".dlv-notes-field .dlv-target"), input: await rect(".dlv-notes-field textarea"), mic: await rect(".dlv-notes-field [data-mic]"), add: await rect(".dlv-notes-field button[type=submit]") });
        const sel = `voice-sel-phone-${mode.name}.png`;
        await page.shot(join(out, sel));
        manifest.push({ name: sel, device: device.name, mode: mode.name, missing: [...miss], facts: await facts() });
        const mic = await page.run(`__q(".dlv-notes-field [data-mic]")?.dataset.mic ?? null`);
        if (mic) {
          await page.run(`(() => { const f = __q(".dlv-notes-field textarea"); f.value = "Round these"; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
          await page.run(`(__t.standInLevels("demo"), __t.stage("recording", ${J(mic)}, { since: Date.now() - 5000 }), true)`);
          await page.until(`!!__q(".dlv-notes-field .vb.on")`).catch(() => miss.push("recording"));
        }
        await sleep(500);
        const selRec = `voice-sel-rec-phone-${mode.name}.png`;
        await page.shot(join(out, selRec));
        manifest.push({ name: selRec, device: device.name, mode: mode.name, missing: miss, facts: await facts() });
        await page.run(`(__t.cancel(), __t.standInLevels(null), true)`);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest.map((m) => ({ name: m.name, missing: m.missing, facts: m.facts }))));
  await h.close();
}
