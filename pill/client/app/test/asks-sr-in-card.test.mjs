// Every screen reader's words (`.sr`, the kit's `.u-sr`) on an ask's card are placed by a box of their own inside it
// (itm_01MAFGMWKWE586SEXVFFTPD0F2, #52501 M1; itm_01MAFY0BD8PEKAGHHX87VWAFZ1, #53604; itm_01MAGTXNKA1R881WG91573A5AF,
// #56020): each is held at the start edge of the box that places it (app.css, unified.css), so a host with no placing
// box of its own leaves it at the start of a box further out, away from what it names. Read on the ask's own screen
// (`.main.akv`) and on its card in the thread (`article.ask`), for the hosts the asks draw: a question's legend, an
// answer in words (`.akf`), a kind's mark (`.hx`), a read part's chosen line, a script approval's heading and its Copy
// (`.u-ib`), the figures' caption, a stat chart's change (`.vsd`), an editable proposal's label, a new project's
// heading, a secret's saved ones, its covered field and its answer in words, computer use's panel (`.cua-ap`), and the
// Quick review bar. At 1440 with a mouse, at 834 and 390 with a finger, in Dark and in Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { seedAsks } from "./asks-interactive-world.mjs";
import { srOutside } from "./sr-in-card.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args, thread) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    throw new Error(`${name} refused: ${String(e.stdout ?? "").slice(0, 800)} ${String(e.stderr ?? "").slice(0, 400)}`);
  }
};
const keep = (hub, name, value) => execFileSync(HUB, ["secret", name, "--data", hub], { input: value, stdio: ["pipe", "ignore", "pipe"] });
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? out?.result?.output?.ask?.id ?? out?.output?.ask?.id ?? null;
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const part = (id, pid) => `${view(id)}?.querySelector(${J(`[data-part="${pid}"]`)})`;
const pickIn = (id, pid, label) => `[...${part(id, pid)}.querySelectorAll('.aop-o')].find((o) => o.textContent.includes(${J(label)})).querySelector('input').click()`;
const SCRIPT = ["#!/usr/bin/env bash", "set -euo pipefail", "mv -n ~/Downloads/*.pdf ~/Documents/Sorted/"].join("\n");

/** A project and a thread that asks one of each host, and a routine's script approval from a thread outside any project. */
function seed(hub, tag) {
  const project = madeId(cmd(hub, "project.create", { name: `Screen reader ${tag}` }));
  const thread = madeId(cmd(hub, "thread.create", { project, title: `Plan the offsite ${tag}` }));
  assert.ok(project && thread, "the project and its thread");
  const raise = (args) => {
    const out = cmd(hub, "ask.raise", { thread, ...args }, thread);
    const id = madeId(out) ?? rows(hub, "ask").find((a) => a.title === args.title)?.id;
    assert.ok(id, J(out).slice(0, 400));
    return id;
  };
  const venue = raise({
    title: `Plan the offsite day ${tag}`,
    context: "The offsite is in two weeks and the venue must be booked by Friday, so the team can send invites.",
    figures: [{ label: "Hall", value: "$400", note: "deposit, refunded after" }],
    blocks: [{ kind: "chart", title: "Cost a head", spec: { kind: "stat", value: 42, delta: 8 } }],
    parts: [
      { id: "venue", kind: "choice", question: "Where do we hold it?", recommended: "hall", options: [{ id: "hall", label: "The hall", consequence: "Indoors, with a projector." }, { id: "park", label: "The park", consequence: "Free, outdoors." }] },
      { id: "rain", kind: "text", question: "What do we do if it rains?", when: { selected: { part: "venue", option: "park" } } },
      { id: "book", kind: "approve", action: "Book the venue", does: "Pays the deposit and holds the date.", where: "The venue's booking page", undo: "Cancel within a week for a refund." },
    ],
  });
  const tone = raise({ title: `Pick the tone ${tag}`, context: "The release notes go out on Monday.", parts: [{ id: "tone", kind: "choice", question: "Which tone?", recommended: "warm", options: [{ id: "warm", label: "Warm", consequence: "Friendly." }, { id: "plain", label: "Plain", consequence: "Short." }] }] });
  const name = raise({ title: `Name the release ${tag}`, context: "The release needs a name before the notes go out.", parts: [{ id: "name", kind: "text", question: "What do we call it?", recommended: "Juniper" }] });
  const colour = raise({ title: `Pick the poster colour ${tag}`, context: "The posters go to print soon.", parts: [{ id: "colour", kind: "choice", question: "Which colour leads?", recommended: "sea", options: [{ id: "sea", label: "Sea blue", consequence: "Calm." }, { id: "sun", label: "Sun yellow", consequence: "Loud." }] }] });
  const chose = cmd(hub, "ask.answer", { ask: colour, part: "colour", value: { kind: "chosen", options: ["sea"] } });
  assert.ok(chose.ok !== false, J(chose).slice(0, 400));
  // A secret already saved: the ask opens on the saved ones, and offers a new one or an answer in words.
  const kept = `venue-token-${tag.replace(/\W+/g, "-")}`;
  keep(hub, kept, ["sample", "value", "kept"].join("-"));
  const secret = raise({ title: `Use the venue's token ${tag}`, context: "The booking page needs it to hold the date.", parts: [{ id: "s", kind: "secret", name: kept, what: "A token to book the venue with", service: "Venue" }] });
  // Computer use, off on the demo's live machine: the panel says so and offers to turn it on.
  const studio = rows(hub, "node").find((n) => n.name === "Studio server");
  assert.ok(studio, "the demo's Studio server");
  if (studio.cua?.enabled !== false) cmd(hub, "node.cua_configure", { node: studio.id, enabled: false });
  const desktop = raise({ title: `Use the desktop ${tag}`, context: "The supplier takes orders only in its own app.", parts: [{ id: "cua", kind: "computer_use", node: studio.id, what: "Fill in the supplier's order form" }] });
  const proposer = madeId(cmd(hub, "thread.create", { title: `Downloads helper ${tag}` }));
  cmd(hub, "routine.propose", { scope: { kind: "workspace" }, name: `Sort the downloads ${tag}`, note: "Moves finished PDFs out of Downloads.", when: { kind: "every", interval: 3_600_000 }, does: { kind: "script", script: { kind: "inline", interpreter: "/bin/bash", content: SCRIPT } }, settings: { ends: { kind: "never" }, limits: { per_day: 24 } } }, proposer);
  const script = rows(hub, "ask").find((a) => a.thread === proposer && a.state === "open")?.id;
  assert.ok(script, `${tag}: the script approval`);
  const { text, accounting } = seedAsks(hub, project, ` ${tag}`);
  return { project, thread, proposer, venue, tone, name, colour, secret, desktop, script, proposal: text.id, setup: accounting.id };
}

for (const [width, height, finger] of [
  [1440, 900, false],
  [834, 1194, true],
  [390, 844, true],
]) {
  test(`every screen reader's words on an ask's card are placed on it, at ${width}`, async (t) => {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    // Each place is read whole and said: a run without the fix names every host it finds.
    const found = [];
    const seen = [];
    const hostsSeen = new Set();
    const settle = () => app.run(`Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 1500))]).then(() => true)`);
    const check = async (where, card) => {
      await settle();
      const out = await app.run(srOutside(card));
      const hosts = await app.run(`[...((${card})?.querySelectorAll('.sr, .u-sr') ?? [])].filter((e) => e.getClientRects().length).map((e) => e.parentElement.tagName.toLowerCase() + '.' + (e.parentElement.getAttribute('class') ?? '').trim().split(/\\s+/)[0])`);
      seen.push(`${where}: ${hosts.join(", ") || "none"}`);
      for (const h of hosts) hostsSeen.add(h);
      for (const o of out) {
        found.push(`${where}: ${o}`);
        console.log(`not placed by its own box: ${where}: ${o}`);
      }
    };
    const shot = async (name) => {
      if (SHOTS) await app.shot(join(SHOTS, `sr-in-card-${name}.png`));
    };
    try {
      if (finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      }
      for (const mode of ["ink", "paper"]) {
        const tag = `${width} ${mode}`;
        if (mode === "paper") {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
        }
        const s = seed(app.hub, tag);
        const open = async (project, id) => {
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(id)} } })`);
          await app.until(`!!${view(id)}?.querySelector('h1')`, 20_000);
        };

        // The ask's own screen: a question's legend and its options, a recommended answer, an approval.
        await open(s.project, s.venue);
        await check(`${tag} offsite`, view(s.venue));
        // The park picked, its follow-up asks for words: an answer in words (`.akf`) and its label.
        await app.run(pickIn(s.venue, "venue", "The park"));
        await app.until(`!!${part(s.venue, "rain")}?.querySelector('.akf textarea')`, 10_000);
        await check(`${tag} offsite, the park picked`, view(s.venue));
        await shot(`offsite-${width}-${mode}`);
        await open(s.project, s.tone);
        await check(`${tag} tone`, view(s.tone));
        await open(s.project, s.name);
        await app.until(`!!${view(s.name)}.querySelector('.akf textarea, textarea')`, 10_000);
        await check(`${tag} name`, view(s.name));
        // An answered ask, read: its chosen option says so.
        await open(s.project, s.colour);
        await app.until(`!!${view(s.colour)}.querySelector('.akv-o[data-chosen]')`, 10_000);
        await check(`${tag} colour, answered`, view(s.colour));
        await shot(`answered-${width}-${mode}`);
        // A secret: its saved ones, then a new one's covered field, then an answer in words.
        await open(s.project, s.secret);
        const sec = `${view(s.secret)}?.querySelector('.um-secret')`;
        const press = (sel, words) => app.run(`[...${view(s.secret)}.querySelectorAll(${J(sel)})].find((b) => b.getClientRects().length && b.textContent.trim() === ${J(words)}).click()`);
        await app.until(`${sec}?.dataset.mode === 'saved'`, 20_000);
        await check(`${tag} secret, saved ones`, view(s.secret));
        await shot(`secret-saved-${width}-${mode}`);
        await press(".um-secret-seg [data-slot=segmented-control-item]", "Paste a new one");
        await app.until(`${sec}?.dataset.mode === 'paste'`, 10_000);
        await check(`${tag} secret, a new one`, view(s.secret));
        await shot(`secret-paste-${width}-${mode}`);
        await press(".um-secret-lk", "Answer in words");
        await app.until(`${sec}?.dataset.mode === 'words'`, 10_000);
        await check(`${tag} secret, in words`, view(s.secret));
        await shot(`secret-words-${width}-${mode}`);
        // Computer use: its panel's state, and its button's.
        await open(s.project, s.desktop);
        await app.until(`${view(s.desktop)}?.querySelector('.cua-ap')?.dataset.phase === 'off'`, 15_000);
        await check(`${tag} computer use`, view(s.desktop));
        await shot(`computer-use-${width}-${mode}`);
        // A routine's script approval.
        await open(null, s.script);
        await check(`${tag} script approval`, view(s.script));
        // A proposal to edit in place, and a whole new project's setup.
        await open(null, s.proposal);
        await app.until(`!!${view(s.proposal)}.querySelector('.aki-prop textarea')`, 15_000);
        await check(`${tag} proposal`, view(s.proposal));
        await shot(`proposal-${width}-${mode}`);
        await open(null, s.setup);
        await app.until(`!!${view(s.setup)}.querySelector('.aki-ps')`, 15_000);
        await check(`${tag} new project`, view(s.setup));
        await shot(`setup-${width}-${mode}`);
        // Quick review, from the project's Inbox: the bar's `Ask 1 of n`.
        const go = width <= 600 ? ".mbi-rq" : ".main.akn .rq-go";
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "needs" } })`);
        await app.until(`!!document.querySelector(${J(go)})`, 20_000);
        await app.run(`document.querySelector(${J(go)}).click()`);
        await app.until(`!!document.querySelector('.main.akv[data-review-queue] .rq-pos')`, 20_000);
        await check(`${tag} quick review`, `document.querySelector('.main.akv[data-review-queue]')`);
        await app.run(`document.querySelector('.main.akv[data-review-queue] .rq-exit').click()`);
        await app.until(`!document.querySelector('.main.akv[data-review-queue]')`, 10_000);

        // On their cards in the thread: a kind's mark in the title, options as buttons, an answer in words. (An answered
        // ask's card leaves the thread: the open ones are there.)
        await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(s.thread)} } })`);
        const titles = [`Plan the offsite day ${tag}`, `Pick the tone ${tag}`, `Name the release ${tag}`, `Use the venue's token ${tag}`, `Use the desktop ${tag}`];
        await app.until(`${J(titles)}.every((t) => [...document.querySelectorAll('.th article.ask')].some((a) => a.getAttribute('aria-label') === t))`, 30_000);
        const panel = `document.querySelector(${J(`.th article.ask[aria-label="Use the desktop ${tag}"] .cua-ap`)})`;
        await app.until(`${panel}?.dataset.phase === 'off'`, 15_000);
        await settle();
        const cards = await app.run(`[...document.querySelectorAll('.th article.ask')].map((a) => a.getAttribute('aria-label'))`);
        for (const [i, label] of cards.entries()) {
          await app.run(`document.querySelectorAll('.th article.ask')[${i}].scrollIntoView({ block: 'center' })`);
          await check(`${tag} thread card ${J(label)}`, `document.querySelectorAll('.th article.ask')[${i}]`);
        }
        await shot(`thread-${width}-${mode}`);
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(s.proposer)} } })`);
        await app.until(`document.querySelectorAll('.th article.ask').length >= 1`, 30_000);
        await check(`${tag} thread card, script approval`, `document.querySelector('.th article.ask')`);
        await shot(`thread-script-${width}-${mode}`);
      }
      console.log(`screen reader words read:\n  ${seen.join("\n  ")}`);
      // The hosts this guards were drawn and read, so a change that stops drawing one is said rather than passed.
      for (const h of ["label.akf", "span.hx", "p.ol", "section.akv-scp", "fieldset.aop", "table.fg", "p.vsd", "fieldset.um-secret-pick", "label.um-secret-f", "div.um-secret-new", "label.um-secret-wf", "div.cua-ap", "button.u-ib", "div.aki-prop", "section.aki-ps", "span.num"]) assert.ok(hostsSeen.has(h), `${h} read: ${[...hostsSeen].join(", ")}`);
      assert.deepEqual(found, [], "every screen reader's words placed by a box of their own on the card");
    } finally {
      await app.close();
    }
  });
}
