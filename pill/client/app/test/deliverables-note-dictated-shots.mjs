// Layer 2 pictures for the Dictated mark on deliverable notes and replies (the 4-layer UI gate,
// `engineering/ui-quality-gate`): a Markdown deliverable Expanded (desktop 1440 by 900 with a mouse, tablet 834 by 1194
// with a finger) and in a phone's Full screen (390 by 844, a finger), Dark and Light, with Notes open on:
//
//   - a sent note said aloud, with an agent's typed reply and the member's spoken one under it (the quiet Dictated mark
//     under each spoken body, the asks' `DictatedNote`);
//   - a sent note typed (no mark);
//   - a spoken draft and a spoken reply waiting for Send (the waveform alone beside "You, not sent").
//
//   - dictated-<device>-<mode>:      at rest;
//   - dictated-pop-<device>-<mode>:  the spoken note's mark pressed, its word open ("Sent with dictation").
//
// Not a test: a state that does not draw is still shot, and named in manifest.json with what was missing.
//
//   CHROME=… [IMG=1] [DEVICES=desktop,tablet,phone] [MODES=dark,light] node test/deliverables-note-dictated-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COARSE_FLAGS, harness } from "./deliverables-voice-harness.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "note-dictated-shots");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = pick(process.env.DEVICES);
const ONLY_MODES = pick(process.env.MODES);

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
].filter((d) => !ONLY_DEVICES || ONLY_DEVICES.has(d.name));
const MODES = [
  { name: "dark", mode: "ink", theme: "dark" },
  { name: "light", mode: "paper", theme: "light" },
].filter((m) => !ONLY_MODES || ONLY_MODES.has(m.name));

const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AGENT = { kind: "thread", thread: T };
const ME = { kind: "member", member: "mem_1" };
const row = (id, over) => ({ id, deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, author: ME, status: "open", remap_state: "exact", created_at: 1, updated_at: 1, ...over });
const NOTES = [
  row("dnt_1", {
    body: "Make the risks header bolder and move the pricing table above the timeline.",
    batch_state: "sent",
    sent_at: 1,
    voice: true,
    replies: [
      { author: AGENT, body: "Done in rev 7: the table now leads the section.", at: 2 },
      { author: ME, body: "Thanks, and round the totals to the nearest thousand.", at: 3, voice: true },
    ],
  }),
  row("dnt_2", { body: "Check the totals against the ledger before Friday.", author: AGENT, batch_state: "sent", sent_at: 1 }),
  row("dnt_3", { body: "Tighten the intro so it fits on one screen.", batch_state: "draft", voice: true, created_at: 4 }),
];

// The tip's own look (`.tipp`: its fill, corners and shadow) is in first-under-settings.css, which the app loads for every screen
// (main.tsx) and the voice harness does not: taken from the app's own sheet, so the open word is drawn as in the app.
const TIP_CSS = readFileSync(resolve(import.meta.dirname, "../src/design/first-under-settings.css"), "utf8")
  .split("\n")
  .filter((l) => /^\.tipp[{:]/.test(l))
  .join("\n")
  // Its tokens are the app's older names, set by the app as it starts; here, the unified ones they stand for.
  .concat("\n.dict-pop.tipp{--control:var(--u-control);--text:var(--u-text);--shade:var(--u-shade)}");
if (!TIP_CSS.includes("background")) throw new Error("first-under-settings.css: no .tipp rule with its fill");

const manifest = [];
const h = await harness({ img: process.env.IMG === "1" });
let page = h.page;
let coarse = false;
const rect = (sel) => page.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; })()`);
try {
  for (const device of DEVICES) {
    if (device.touch !== coarse) {
      page = await h.open(device.touch ? COARSE_FLAGS : []);
      coarse = device.touch;
    }
    await page.emulate(device);
    for (const mode of MODES) {
      await page.run(`(document.documentElement.dataset.mode = ${J(mode.mode)}, true)`);
      const base = { placement: device.placement, thread: T, steer: true, notesOpen: true, real: true, theme: mode.theme, notes: NOTES };
      const missing = [];
      // The reply queue lives for the app's whole life: the last mode's waiting reply is taken off first.
      await page.run(`(__t.queueReply("del_v", "dnt_2", null), window.__m?.dispose(), window.__m = __t.mount(${J(base)}), true)`);
      await page.until(`!!__q('.dlv-note[data-note="dnt_1"] .me-dict')`, 20_000).catch(() => missing.push("mark"));
      await page.until(`!!__q(".dla-md, .dla-doc, article")`, 20_000).catch(() => missing.push("markdown"));
      // A spoken reply waiting for Send: queued through the rail's own Reply, as a member's would be.
      const replyMic = await page.run(`(() => { const b = [...__q('.dlv-note[data-note="dnt_2"]').querySelectorAll("button")].find((x) => x.textContent.trim() === "Reply"); b?.click(); return !!b; })()`);
      if (replyMic) {
        await page.until(`!!__q('.dlv-note[data-note="dnt_2"] form [data-mic]')`).catch(() => missing.push("reply mic"));
        const id = await page.run(`__q('.dlv-note[data-note="dnt_2"] form [data-mic]')?.dataset.mic ?? null`);
        if (id) {
          await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}, { text: "Yes, matched to the March ledger" }), true)`);
          await page.until(`__q('.dlv-note[data-note="dnt_2"] form textarea')?.value.length > 0`).catch(() => missing.push("reply words"));
          await page.run(`(__q('.dlv-note[data-note="dnt_2"] form button[type=submit]').click(), true)`);
          await page.until(`!!__q('.dlv-note[data-reply="waiting"] .qdict')`).catch(() => missing.push("waiting mark"));
        }
      } else missing.push("reply");
      await page.run(`(__q('.dlv-notes-scroll')?.scrollTo(0, 0), true)`);
      await sleep(400);
      const facts = {
        coarse: await page.run(`matchMedia("(pointer: coarse)").matches`),
        mark: await rect('.dlv-note[data-note="dnt_1"] .me-dict'),
        body: await rect('.dlv-note[data-note="dnt_1"] > .dlv-note-body'),
        replyMark: await rect('.dlv-note[data-note="dnt_1"] .dlv-reply .me-dict'),
        draftMark: await rect('.dlv-note[data-note="dnt_3"] .qdict'),
        waitingMark: await rect('.dlv-note[data-reply="waiting"] .qdict'),
        notes: await rect(".dlv-notes"),
      };
      const name = `dictated-${device.name}-${mode.name}.png`;
      await page.shot(join(out, name));
      manifest.push({ name, device: device.name, mode: mode.name, missing, facts });

      // Its word, open.
      const miss = [];
      await page.run(`(document.getElementById("tip-css") ?? document.head.appendChild(Object.assign(document.createElement("style"), { id: "tip-css", textContent: ${J(TIP_CSS)} })), true)`);
      // Pressed as a person presses it: in view first (on a phone the sheet scrolls it there).
      await page.run(`(__q('.dlv-note[data-note="dnt_1"] .me-dict')?.scrollIntoView({ block: "center" }), true)`);
      await sleep(200);
      await page.run(`(__q('.dlv-note[data-note="dnt_1"] .me-dict')?.click(), true)`);
      await page.until(`!!document.querySelector(".dict-pop")`).catch(() => miss.push("popover"));
      await sleep(300);
      const pop = `dictated-pop-${device.name}-${mode.name}.png`;
      await page.shot(join(out, pop));
      manifest.push({ name: pop, device: device.name, mode: mode.name, missing: miss, facts: { pop: await rect(".dict-pop"), mark: await rect('.dlv-note[data-note="dnt_1"] .me-dict'), notes: await rect(".dlv-notes") } });
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest.map((m) => ({ name: m.name, missing: m.missing, facts: m.facts }))));
  await h.close();
}
