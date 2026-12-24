// Pictures of a member's own chat with their assistant for the UI
// Quality Gate's visual audit: Assistant → You → Open chat, on a workspace where his one assistant thread is long (a
// turn of 1,700 actions after his iMessage messages, past the six pages a feed reads back by itself) and his
// assistant has since begun ten helpers and handoffs, each tagged for him. Before #32663 the chat drew three of
// those, empty, under Show earlier with the empty-chat line, and Full thread opened one of them. Since #38756 there is
// no Show earlier: older messages come in by themselves as the transcript nears its top, and what was on screen stays.
//
//   chat     the chat at its foot: his messages and the assistant's replies drawn by themselves (the 1,700 actions
//            crossed with nothing pressed), no empty line, no Show earlier; beside it (from 880px of the pane) the
//            Threads column, only his assistant thread, Showing
//   about    where the column is a sheet (iPad portrait, phone): About you open, the same Threads
//   earlier  scrolled up by the wheel until nothing older comes: older pieces read by themselves, never the empty
//            line, a bubble on screen kept within 1px as each load lands above it (`MEASURED …-drift`)
//   loading  (#38756 Step 4, M7) another contact's long chat, two conversation threads of 25 messages each on screen
//            and 25 more read back across 1,700 actions (a run of one sender's that a page boundary splits): scrolled
//            up a screen at a time, each load that lands is measured before the frame is painted (`MEASURED
//            …-long-drift`, never empty, ≤1px), and the frame is taken while "Loading earlier…" floats over it
//   find-loading  (#38756 R2-P2) the same, with Find open: "Loading earlier…" comes under Find's bar, never under it
//            (`.tf-float` and `.cc-hud > p` share no pixel)
//   full     Full thread pressed: the route opened is his assistant thread
//
// On every frame, each run's side is read (#33571, the parts.ts header): on his own chat what he sent sits at the end
// side and his assistant's at the start, as on his phone; the Writing dots on his assistant's side. And the native look
// (#32663 Round 2): solid grounds with no outline (his in blue, his assistant's in the in-tone, Ink's or Paper's), 18px
// pills whose clusters close their inner corners, one tail on each cluster's last bubble, no time between a cluster's
// bubbles, no time shown at rest where a mouse hovers, and the contact column's address on one line.
//
// Desktop 1440x900 (a mouse that hovers: fine pointer, any-hover hover), iPad landscape 1194x834 and portrait 834x1194, Phone 390x844 (a finger: coarse, no
// hover), Ink (dark) and Paper (light). Not a test: what each picture read is kept in notes.json, and anything found
// wrong is listed under `found` there and makes it exit 1.
//
// CHROME=… node test/channel-chat-owner-shots.mjs <folder>
//   SHOTS_DEVICES=desktop,ipad-landscape,ipad-portrait,phone and SHOTS_MODES=ink,paper take a part of the set.
//   SHOTS_SCALE (default 0.36, 0.55 on a phone) and SHOTS_QUALITY (default 50) size the WebP beside each PNG.

import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/channel-chat-owner");
mkdirSync(out, { recursive: true });
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const found = [];
const measured = {};
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.output?.thread ?? null;

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "ipad-landscape", width: 1194, height: 834, finger: true },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

const OWNER_HANDLE = "+1 415 555 0100";
const SAID = ["Can you find a table for four on Friday?", "Somewhere near the office, 7pm", "Thanks, book the second one"];
const LONG = Number(process.env.SHOTS_LONG ?? 1700);
const LONG_ROUNDS = 12;
const ASKED = ["Can you look at flights to Lisbon for the second week of May, ideally landing before lunch so we keep the afternoon?", "What about somewhere to stay near the river, walking distance to the old town, for two nights?", "Is the museum open on the Monday, or should we move it to the Tuesday morning instead?", "Book dinner for the first night somewhere with a terrace, around eight, for two people please", "How do we get back to the airport on the last day if the flight is at seven in the evening?", "Can you put all of it in one note I can send to Sam tonight?"];
const LINES = ["Found two flights that land before noon", "The 9:40 is cheaper by about forty dollars", "Hotel near the river has a room for both nights", "Want me to hold it until tonight?", "Checked: the museum is closed on Mondays", "Dinner at eight works, I booked the terrace", "The train back leaves at 17:12 from Oriente", "I'll send the confirmations as they come in"];
const SUBS = ["Prepare Google Verification", "Pay Fine Diner deposit", "Emirates Flight check-in", "Renew passport form", "Compare gym plans", "Track parcel", "Draft landlord email", "Gift ideas for Noor", "Find a plumber", "Sort receipts"];

// A mouse that hovers, said at launch (browser.mjs HOVER_FLAGS): the desktop frames read the rest state a mouse sees.
// The finger frames turn on touch emulation, which says a coarse pointer and no hover over it until it is turned off.
const app = await openApp({ width: 1440, height: 900, hover: true });
const hub = app.hub;
const step = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    notes.push(`${what}: ${String(e?.message ?? e).slice(0, 400)}`);
    return null;
  }
};
const thread = (id) => rows(hub, "thread").find((t) => t.id === id) ?? null;
/** Until the thread has told every turn it was given. */
async function settle(id, what, ms = 240_000) {
  const end = Date.now() + ms;
  for (;;) {
    const t = thread(id);
    if (t && !t.turn && !(t.queued ?? []).length && t.state !== "running") return t;
    if (Date.now() > end) throw new Error(`${what}: not settled (${J({ state: t?.state, turn: !!t?.turn, queued: (t?.queued ?? []).length, last_seq: t?.last_seq })})`);
    await wait(500);
  }
}
/** What the owner writes on iMessage: posted to the demo channel's webhook, as the provider would. */
function post(text, n) {
  const addr = readFileSync(join(hub, "hooks.addr"), "utf8").trim();
  const [host, port] = addr.split(":");
  const body = J({ type: "message", from: OWNER_HANDLE, text, id: `owner-${n}-${Date.now()}`, at: Date.now() });
  return new Promise((res) => {
    const r = httpRequest({ host, port: Number(port), path: "/hooks/iMessage", method: "POST", headers: { "content-type": "application/json", "x-secret": "a-demo-webhook-secret", "content-length": Buffer.byteLength(body) } }, (a) => (a.resume(), res(a.statusCode)));
    r.on("error", (e) => res(String(e)));
    r.end(body);
  });
}

// ------------------------------------------------------------------ the owner's workspace
const world = {};
await step("seed", async () => {
  for (let i = 0; i < 240 && !existsSync(join(hub, "hooks.addr")); i++) await wait(250);
  const owner = rows(hub, "contact").find((c) => c.access?.tier === "owner");
  if (!owner) throw new Error("no owner contact");
  world.owner = owner.id;
  // His assistant's replies to him go out unasked, as a member who lets it write outside would have them.
  await step("standing approval", () => cmd(hub, "rule.add", { scope: { kind: "workspace" }, text: "Writing to people outside is fine", kind: { kind: "standing", standing: { gate: "outside", notice_after_use: false } } }));
  // His iMessage messages, one at a time, each answered on iMessage by his assistant thread.
  for (const [n, text] of SAID.entries()) {
    const status = await post(text, n);
    if (status !== 200) throw new Error(`webhook ${n}: ${status}`);
    let own = null;
    for (let i = 0; i < 120 && !own; i++, await wait(250)) own = rows(hub, "workspace")[0]?.assistant_thread ?? null;
    if (!own) throw new Error("no assistant thread after his message");
    world.own = own;
    await settle(own, `message ${n}`);
    const sent = await step(`reply ${n}`, () => cmd(hub, "channel.send", { channel: "iMessage", to: world.owner, messages: [n === 0 ? "Found two: Dishoom at 7 and Barrafina at 7:30" : n === 1 ? "Both are a five minute walk" : "Booked Barrafina for four, Friday 7:30"] }, own));
    if (sent) notes.push(`reply ${n}: ${J(sent?.result?.output ?? sent).slice(0, 160)}`);
  }
  // Then a long turn of work in the same thread, longer than the six pages a feed reads back by itself: the chat opens
  // with nothing said on iMessage in what it holds, Show earlier above (never the empty line), and reads on from there.
  cmd(hub, "thread.send", { thread: world.own, text: `show me a long run of work ${LONG}` });
  await wait(1000);
  await settle(world.own, "the long run", 1_200_000);
  // Then what his assistant began since: helpers and handoffs, each tagged for him as the record keeps them apart.
  world.subs = [];
  for (const [i, title] of SUBS.entries()) {
    const as = i % 2 ? "handoff" : "helper";
    const got = await step(`${as} ${title}`, () => cmd(hub, "thread.create", { title, harness: "claude-code", parent: { thread: world.own, as } }, world.own));
    const id = made(got) ?? rows(hub, "thread").find((t) => t.title === title)?.id ?? null;
    if (id) world.subs.push(id);
  }
  const all = rows(hub, "thread");
  const own = all.find((t) => t.id === world.own);
  measured.seed = {
    own: { id: own?.id, title: own?.title, last_seq: own?.last_seq, origin: own?.origin?.kind, parent: own?.parent ?? null },
    subs: world.subs.map((id) => all.find((t) => t.id === id)).map((t) => ({ title: t?.title, parent: t?.parent?.as ?? null, origin: t?.origin?.kind, tagged: t?.assistant?.contact_id === world.owner })),
  };
  world.subTitles = SUBS;
  // A long chat for the long scene (M7), after the pictures' own seed: rounds of a message of his on iMessage and his
  // assistant's reply (as the pictures' seed does), then a second long run in his assistant thread, then as many
  // rounds again, so the run his assistant's replies and his messages make is split by a page boundary; and a second
  // conversation of his on this line opened beside it. The hub lets a thread write to someone at most 30 times an
  // hour (3 already went) and 8 times since the member last wrote in it: 24 replies, he writes in it before every 7.
  // The pictures above are taken first, as they were, on what was there before.
  world.longSeed = async () => {
    let n = 0;
    let sent = 0;
    // A message of his alone (what comes in is never capped), for a history several screens tall on every frame.
    const his = async () => {
      const i = n++;
      const status = await post(`${i + 1}. ${ASKED[i % ASKED.length]}`, 100 + i);
      if (status !== 200) throw new Error(`long webhook ${i}: ${status}`);
      await wait(300);
      await settle(world.own, `the long chat's message ${i + 1}`);
    };
    const round = async () => {
      const i = n++;
      const status = await post(`${i + 1}. ${ASKED[i % ASKED.length]}`, 100 + i);
      if (status !== 200) throw new Error(`long webhook ${i}: ${status}`);
      await wait(300);
      await settle(world.own, `the long chat's message ${i + 1}`);
      if (sent > 0 && sent % 7 === 0) {
        cmd(hub, "thread.send", { thread: world.own, text: `Keep me posted on Lisbon (${sent / 7})` });
        await wait(600);
        await settle(world.own, `the long chat's note ${sent / 7}`);
      }
      cmd(hub, "channel.send", { channel: "iMessage", to: world.owner, messages: [`${i + 1}. ${LINES[i % LINES.length]}`] }, world.own);
      sent += 1;
    };
    for (let k = 0; k < LONG_ROUNDS; k++) await round(), await his();
    cmd(hub, "thread.send", { thread: world.own, text: `show me a long run of work ${LONG}` });
    await wait(1000);
    await settle(world.own, "the long chat's second long run", 1_200_000);
    for (let k = 0; k < LONG_ROUNDS; k++) await round(), await his();
    const second = made(cmd(hub, "thread.create", { title: "Lisbon trip", harness: "claude-code", origin: { kind: "channel", channel: "iMessage", contact: world.owner } })) ?? rows(hub, "thread").find((t) => t.title === "Lisbon trip")?.id ?? null;
    if (!second) throw new Error("no second conversation thread");
    world.second = second;
  };
  world.ownTitle = own?.title ?? "";
  if (Number(own?.last_seq ?? 0) < LONG) found.push(`the long run is short: last_seq ${own?.last_seq}`);
  // Every thread of his (where each of his messages went), and what was sent to him.
  measured.his = all.filter((t) => t.id === world.own || t.assistant?.contact_id === world.owner || t.origin?.contact === world.owner).map((t) => ({ id: t.id, title: t.title, origin: t.origin?.kind, parent: t.parent?.as ?? null, last_line: String(t.last_line ?? "").slice(0, 60) }));
});
notes.push(`seed: ${J(measured.seed ?? null).slice(0, 2000)}`);

// ------------------------------------------------------------------ the pictures
/** What the chat draws now. */
const READ = `(() => {
  const cc = document.querySelector('section.cc');
  if (!cc) return null;
  const titles = (root) => root ? [...root.querySelectorAll('.ccths li')].map((li) => ({ name: (li.querySelector('.u-row-n')?.textContent ?? li.textContent).trim(), showing: !!li.querySelector('[aria-current=true], [current=true]') || /Showing/.test(li.textContent) })) : null;
  const loading = cc.querySelector('.cc-hud .cc-more');
  const trx = cc.querySelector('.trx');
  return {
    bubbles: cc.querySelectorAll('.trx .bu').length,
    texts: [...cc.querySelectorAll('.trx .bu')].map((b) => b.textContent.trim()).slice(-8),
    empty: cc.querySelector('.trx .emp')?.textContent ?? null,
    showEarlier: [...cc.querySelectorAll('button')].some((b) => /Show earlier/i.test(b.textContent ?? '')),
    loading: !!loading,
    retry: cc.querySelector('.cc-hud .cc-err button') ? Math.round(cc.querySelector('.cc-hud .cc-err button').getBoundingClientRect().height) : null,
    top: trx ? Math.round(trx.scrollTop) : null,
    foot: trx ? Math.round(trx.scrollHeight - trx.scrollTop - trx.clientHeight) : null,
    beside: titles(cc.querySelector('aside.ccx')),
    sheet: titles(document.querySelector('.ccsheet')),
    full: !!cc.querySelector('.ccfoot button'),
    // Each run: who sent it, the side it says, and where its first bubble sits in its row.
    runs: [...cc.querySelectorAll('.trx .rn')].map((rn) => {
      const b = rn.querySelector('.bu')?.getBoundingClientRect();
      const r = rn.getBoundingClientRect();
      return { from: rn.dataset.from, side: rn.dataset.side ?? null, writing: /writing/i.test(rn.getAttribute('aria-label') ?? ''), at: !b ? null : Math.abs(b.right - r.right) < 2 && b.left - r.left >= 2 ? 'end' : 'start' };
    }),
    sideways: document.documentElement.scrollWidth > innerWidth + 1,
    find: (() => {
      const f = cc.querySelector('.cctr[data-tf-open] .tf-float')?.getBoundingClientRect();
      const p = cc.querySelector('.cc-hud>p')?.getBoundingClientRect();
      if (!f || !p) return null;
      const area = Math.max(0, Math.min(f.right, p.right) - Math.max(f.left, p.left)) * Math.max(0, Math.min(f.bottom, p.bottom) - Math.max(f.top, p.top));
      return { overlap: Math.round(area), gap: Math.round(p.top - f.bottom) };
    })(),
    // The native look: each run's bubbles (ground, line, corners, place in its cluster, tail), its time, and the facts.
    hovers: matchMedia('(any-hover: hover)').matches,
    look: [...cc.querySelectorAll('.trx .rn')].map((rn) => ({
      side: rn.dataset.side ?? null,
      cont: rn.hasAttribute('data-cont'),
      nextCont: rn.nextElementSibling?.matches?.('.rn[data-cont]') ?? false,
      stamp: !!rn.querySelector(':scope > .chts'),
      stampShown: (() => { const t = rn.querySelector(':scope > .chts'); return !!t && getComputedStyle(t).opacity !== '0'; })(),
      bubbles: [...rn.querySelectorAll(':scope > .bu')].map((b) => { const cs = getComputedStyle(b); return { pos: b.dataset.pos ?? null, bg: cs.backgroundColor, line: cs.borderTopWidth, r: [cs.borderStartStartRadius, cs.borderStartEndRadius, cs.borderEndEndRadius, cs.borderEndStartRadius].join(' '), tails: b.querySelectorAll(':scope > .cctail').length, tail: (() => { const t = b.querySelector(':scope > .cctail'); return t ? getComputedStyle(t).color : null; })() }; }),
    })),
    facts: [...cc.querySelectorAll('aside.ccx .u-facts > div, .ccsheet .u-facts > div')].map((d) => { const dd = d.querySelector('dd'); const cs = dd ? getComputedStyle(dd) : null; return { k: d.querySelector('dt')?.textContent ?? '', v: dd?.textContent ?? '', lines: dd ? Math.round(dd.getBoundingClientRect().height / (parseFloat(cs.lineHeight) || 20)) : 0 }; }),
  };
})()`;

/** The grounds of #32663 Round 2, as Chrome reads them: the In-app chat's blue and in-tone, Ink's and Paper's. */
const GROUND = { ink: { out: "rgb(0, 110, 230)", in: "rgb(35, 36, 33)" }, paper: { out: "rgb(0, 104, 219)", in: "rgb(229, 229, 224)" } };

function judge(file, d, m, owner = true, mode = "ink") {
  const bad = [];
  if (!m) return [`${file}: no chat on screen`];
  if (m.showEarlier) bad.push("a Show earlier button drawn");
  if (m.bubbles === 0 && !m.loading) bad.push("no message drawn, and nothing loading");
  if (/-earlier\.png$/.test(file) && m.bubbles === 0) bad.push("scrolled up, still no message drawn");
  if (/-chat\.png$/.test(file) && m.foot !== null && m.foot > 48) bad.push(`the chat did not open at its foot (${m.foot}px above it)`);
  if (m.empty && m.loading) bad.push(`the empty line while older messages load: ${J(m.empty)}`);
  if (m.empty && m.bubbles > 0) bad.push(`the empty line beside messages: ${J(m.empty)}`);
  if (m.sideways) bad.push("the page scrolls sideways");
  if (d.finger && m.retry !== null && m.retry < 44) bad.push(`Try again ${m.retry}px under a finger`);
  if (m.find && m.find.overlap > 0) bad.push(`the loading pill under Find's bar: ${J(m.find)}`);
  // His own chat: his messages at the end side, his assistant's (and its writing) at the start, as on his phone.
  for (const run of owner ? (m.runs ?? []) : []) {
    const want = run.from === "them" ? "end" : "start";
    if (run.at !== want || run.side !== (want === "end" ? "out" : "in")) bad.push(`a run of ${run.writing ? "writing" : run.from} at the ${run.at} side (data-side ${run.side}), not the ${want}`);
  }
  if (owner && /-earlier\.png$/.test(file) && !(m.runs ?? []).some((r) => r.from === "them")) bad.push("no run of his own drawn, so its side went unread");
  // The native look (#32663 Round 2).
  const want = GROUND[mode] ?? GROUND.ink;
  const order = [];
  for (const rn of m.look ?? []) {
    if (rn.nextCont && rn.stamp) bad.push(`a time between the bubbles of one cluster (${rn.side})`);
    if (!d.finger && rn.stampShown) bad.push("a time shown at rest where a mouse hovers");
    for (const b of rn.bubbles) {
      order.push(b.pos);
      if (b.line !== "0px") bad.push(`a bubble with a ${b.line} line`);
      if (rn.side && b.bg !== want[rn.side]) bad.push(`a ${rn.side} bubble on ${b.bg}, not ${want[rn.side]}`);
      const corners = b.r.split(" ");
      const inner = rn.side === "out" ? [corners[1], corners[2]] : [corners[0], corners[3]];
      const tight = { solo: [false, false], first: [false, true], mid: [true, true], last: [true, false] }[b.pos];
      if (!tight) bad.push(`a bubble with no place in its cluster: ${J(b.pos)}`);
      else if (inner.some((c, i) => (c === "6px") !== tight[i]) || [corners[0], corners[1], corners[2], corners[3]].some((c) => c !== "6px" && c !== "18px")) bad.push(`a ${b.pos} ${rn.side} bubble's corners ${b.r}`);
      const ends = b.pos === "solo" || b.pos === "last";
      if (b.tails !== (ends ? 1 : 0)) bad.push(`a ${b.pos} bubble with ${b.tails} tails`);
      if (ends && rn.side && b.tail !== want[rn.side]) bad.push(`a ${rn.side} tail in ${b.tail}, not its bubble's ${want[rn.side]}`);
    }
  }
  // A cluster reads solo, or first, mid…, last, never two firsts or a last left open.
  const seq = order.join(" ");
  if (seq && !/^((solo|first( mid)* last) ?)+$/.test(seq)) bad.push(`clusters out of order: ${seq.slice(0, 200)}`);
  for (const f of m.facts ?? []) if (/address/i.test(f.k) && f.lines !== 1) bad.push(`${f.k} ${J(f.v)} on ${f.lines} lines`);
  if (!d.finger && !m.hovers) bad.push("the desktop frame took no mouse that hovers");
  if (d.finger && m.hovers) bad.push("a finger frame that still hovers");
  for (const list of owner ? [m.beside, m.sheet].filter(Boolean) : []) {
    const subs = list.filter((t) => (world.subTitles ?? []).some((s) => t.name.includes(s)));
    if (subs.length) bad.push(`helpers or handoffs listed: ${J(subs.map((t) => t.name))}`);
    const showing = list.filter((t) => t.showing).map((t) => t.name);
    if (world.ownTitle && !(showing.length === 1 && showing[0].includes(world.ownTitle))) bad.push(`Showing is ${J(showing)}, not ${J(world.ownTitle)}`);
  }
  return bad.map((b) => `${file}: ${b}`);
}

async function shot(d, mode, scene, owner = true, settleMs = 700) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  // A mouse rests off the transcript: what it reads is the rest state, no time revealed by a hover.
  if (!d.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }).catch(() => {});
  await wait(settleMs);
  await app.shot(join(out, file));
  // A small WebP of the same frame beside it, for a sandbox that can hand back only what it prints (SHOTS_PRINT=1).
  await step(`${file} webp`, async () => {
    const scale = Number(process.env.SHOTS_SCALE ?? (d.width <= 600 ? 0.55 : 0.36));
    const g = await app.send("Page.captureScreenshot", { format: "webp", quality: Number(process.env.SHOTS_QUALITY ?? 50), clip: { x: 0, y: 0, width: d.width, height: d.height, scale } });
    mkdirSync(join(out, "webp"), { recursive: true });
    writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  });
  const m = await app.run(READ).catch((e) => ({ error: String(e) }));
  measured[file] = m;
  found.push(...judge(file, d, m, owner, mode));
  return m;
}

const open = async () => {
  await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(world.owner)} } })`);
  await app.until(`!!document.querySelector('section.cc .ccfoot')`, 20_000);
  // Its feeds handed up (or the empty line, if they hold nothing): the transcript settled.
  await app.until(`!!document.querySelector('section.cc .trx .bu, section.cc .trx .emp, section.cc .cc-hud .cc-more')`, 30_000).catch(() => notes.push("nothing drawn in 30s"));
  // Its feeds read back by themselves (at most six pages each), and the chat reads on by itself while it holds less
  // than a screen (at most six loads in a row), before the picture.
  await app.until(`document.querySelectorAll('section.cc .trx .bu').length > 0 && !document.querySelector('section.cc .cc-hud .cc-more')`, 90_000).catch(() => notes.push("no message drawn, or still loading, after 90s"));
  await wait(4000);
};

for (const d of DEVICES) {
  await step(`${d.name} setup`, async () => {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  });
  for (const mode of MODES) {
    await step(`${d.name} ${mode}`, async () => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      // A finger (coarse, nothing hovers), or a mouse (fine, hovers): said, never left to headless Chrome's own pointer.
      await app.send("Emulation.setEmulatedMedia", { features: d.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-hover", value: "hover" }, { name: "any-pointer", value: "fine" }] });
      await open();
      const first = await shot(d, mode, "chat");
      if (!first?.beside) {
        await step(`${d.name} ${mode} about`, async () => {
          await app.run(`[...document.querySelectorAll('section.cc .cctools button')].find((b) => /About/.test(b.getAttribute('aria-label') ?? ''))?.click()`);
          await app.until(`!!document.querySelector('.ccsheet .ccths')`, 10_000);
          await shot(d, mode, "about");
          await app.run(`document.querySelector('.ccsheet button[aria-label="Close"]')?.click()`);
          await wait(400);
        });
      }
      await step(`${d.name} ${mode} earlier`, async () => {
        // The member's wheel over the transcript, up, until nothing older comes; each time it reaches the top, the
        // first bubble on screen is held and measured again once the load it set off has landed above it.
        const box = await app.run(`(() => { const r = document.querySelector('section.cc .trx').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        const at = `(() => { const t = document.querySelector('section.cc .trx'); const top = t.getBoundingClientRect().top; const b = [...t.querySelectorAll('.bu[data-at]')].find((x) => x.getBoundingClientRect().top >= top); return { top: t.scrollTop, foot: t.scrollHeight - t.scrollTop - t.clientHeight, n: t.querySelectorAll('.bu').length, at: b?.dataset.at ?? null, y: b ? b.getBoundingClientRect().top - top : null, loading: !!document.querySelector('section.cc .cc-hud .cc-more') }; })()`;
        const drift = [];
        let still = 0;
        let wheels = 0;
        for (; wheels < 24 && still < 3; wheels++) {
          const was = await app.run(at);
          await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -1500 });
          await wait(400);
          await app.until(`!document.querySelector('section.cc .cc-hud .cc-more')`, 60_000).catch(() => notes.push(`${d.name} ${mode}: still loading earlier past 60s`));
          await wait(600);
          const now = await app.run(at);
          // At the top already, scrolled up from the foot: the wheel moved nothing, so the bubble held moves only if a load
          // landing above moved it (at the foot the chat keeps its foot instead).
          if (was.top <= 1 && was.foot > 48 && was.at && now.n > was.n) {
            const y = await app.run(`(() => { const t = document.querySelector('section.cc .trx'); const b = t.querySelector('.bu[data-at="${was.at}"]'); return b ? b.getBoundingClientRect().top - t.getBoundingClientRect().top : null; })()`);
            if (y !== null) drift.push(Math.round(Math.abs(y - was.y) * 10) / 10);
          }
          still = now.top <= 1 && now.n === was.n && !now.loading ? still + 1 : 0;
        }
        measured[`${d.name}-${mode}-drift`] = drift;
        const worst = Math.max(0, ...drift);
        if (worst > 1) found.push(`${d.name} ${mode}: a bubble on screen moved ${worst}px as older messages landed above it`);
        await app.run(`(() => { const t = document.querySelector('section.cc .trx'); if (t) t.scrollTop = 0; })()`);
        const m = await shot(d, mode, "earlier");
        if (m) m.wheels = wheels;
      });
      if (mode === MODES[0]) {
        await step(`${d.name} full thread`, async () => {
          await app.run(`document.querySelector('section.cc .ccfoot button').click()`);
          await wait(1200);
          const hash = await app.run(`location.hash`);
          measured[`${d.name}-full`] = hash;
          if (!String(hash).includes(world.own)) found.push(`${d.name}: Full thread opened ${hash}, not ${world.own}`);
        });
      }
    });
  }
}

// The long scene (M7), once every picture above is taken: the long chat is seeded then, so the pictures above show the
// chat as it was, and each frame and mode reads it from the foot.
for (const d of DEVICES) {
  await step(`${d.name} long setup`, async () => {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: !!d.finger, maxTouchPoints: d.finger ? 5 : 1 });
  });
  for (const mode of MODES) {
    await step(`${d.name} ${mode} long page`, async () => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
    });
      await step(`${d.name} ${mode} long`, async () => {
        if (!world.longSeeded) {
          world.longSeeded = true;
          await world.longSeed();
          notes.push(`long seed: second thread ${world.second}`);
        }
        await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(world.owner)} } })`);
        await app.until(`document.querySelectorAll('section.cc .trx .bu').length >= 10 && !document.querySelector('section.cc .cc-hud .cc-more')`, 60_000);
        // A slower machine, so "Loading earlier…" stays up long enough for its frame (drift is sampled before paint,
        // whatever the speed).
        await app.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await wait(1500);
        // Sampled as each frame is about to be painted (a resize watch made after the chat's, fed a resize each frame).
        await app.run(`(() => {
          const trx = document.querySelector('section.cc .trx');
          const top = (at) => { const b = trx.querySelector('.bu[data-at="' + at + '"]'); return b ? b.getBoundingClientRect().top - trx.getBoundingClientRect().top : null; };
          const w = (window.__drift = { t: null });
          const probe = document.createElement('div');
          probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none';
          document.body.append(probe);
          new ResizeObserver(() => { const t = w.t; if (!t) return; const y = top(t.at); if (y === null) t.missing++; else t.worst = Math.max(t.worst, Math.abs(y - t.from - t.shift)); t.frames++; }).observe(probe);
          let flip = false;
          const feed = () => { probe.style.width = (flip = !flip) ? '2px' : '1px'; requestAnimationFrame(feed); };
          requestAnimationFrame(feed);
          // A screen up at once, as a hand would (its move is no drift), the first bubble then on screen held.
          w.jump = () => {
            const t0 = trx.getBoundingClientRect().top;
            const before = trx.scrollTop;
            trx.scrollTop = Math.max(0, before - Math.round(trx.clientHeight * 0.8));
            const b = [...trx.querySelectorAll('.bu[data-at]')].find((x) => x.getBoundingClientRect().top >= t0);
            w.t = b ? { at: b.dataset.at, from: b.getBoundingClientRect().top - t0, shift: 0, worst: 0, frames: 0, missing: 0 } : null;
            return { top: trx.scrollTop, n: trx.querySelectorAll('.bu').length, at: b?.dataset.at ?? null };
          };
          w.done = () => { const t = w.t; w.t = null; return t ? { worst: Math.round(t.worst * 10) / 10, frames: t.frames, missing: t.missing } : null; };
          w.state = () => ({ top: trx.scrollTop, n: trx.querySelectorAll('.bu').length, loading: !!document.querySelector('section.cc .cc-hud .cc-more'), inLog: !!trx.querySelector('.cc-more, .cc-err') });
        })()`);
        const drift = [];
        let still = 0;
        let shotTaken = false;
        let findShot = false;
        // Only two or three loads land in a cell, so each takes one frame: Ink (dark) with Find open first, then
        // without; Paper (light) without first, then with Find open.
        const findFirst = mode === "ink";
        const findOpen = () => app.run(`!!document.querySelector('section.cc .cctr[data-tf-open] .tf-float .tf-bar')`);
        /** Find opened by its head button (a finger's way in too), or closed by its own Close. */
        const setFind = async (on) => {
          if ((await findOpen()) === on) return;
          const sel = on ? `section.cc button.tf-open[aria-label="Find"]` : `section.cc .tf-bar button[aria-label="Close Find"]`;
          const ok = await app.run(`(() => { const b = document.querySelector(${J(sel)}); b?.click(); return !!b; })()`);
          if (!ok) return notes.push(`${d.name} ${mode}: no ${on ? "Find" : "Close Find"} button`);
          await app.until(`${on ? "" : "!"}document.querySelector('section.cc .cctr[data-tf-open] .tf-float .tf-bar')`, 5_000).catch(() => notes.push(`${d.name} ${mode}: Find did not ${on ? "open" : "close"}`));
        };
        if (findFirst) await step(`${d.name} ${mode} find`, () => setFind(true));
        // Find opened or closed only between loads, once each has landed and been measured: its bar's room at the
        // transcript's top comes and goes with it, which at the very top no scroll can take back, and is no load's drift.
        let toggle = null;
        for (let i = 0; i < 40 && still < 3; i++) {
          const was = await app.run(`window.__drift.jump()`);
          // A load set going: "Loading earlier…" over the transcript; its frame taken once.
          // Waited for in the page itself, so the frame is asked for the moment the pill shows.
          const loading = await app.run(`new Promise((r) => {
            const hud = document.querySelector('section.cc .cc-hud');
            if (!hud) return r(false);
            if (hud.querySelector('.cc-more')) return r(true);
            const ob = new MutationObserver(() => { if (hud.querySelector('.cc-more')) { ob.disconnect(); r(true); } });
            ob.observe(hud, { childList: true, subtree: true });
            setTimeout(() => { ob.disconnect(); r(!!hud.querySelector('.cc-more')); }, 2000);
          })`);
          const wantFind = !findShot && (findFirst || shotTaken);
          if (loading && wantFind && (await findOpen())) {
            // R2-P2: the pill under Find's bar, sharing no pixel with it.
            const m = await shot(d, mode, "find-loading", true, 0);
            // Taken again at the next load if this one landed before its frame.
            if (m?.loading && m?.find) {
              findShot = true;
              world.findFrames = (world.findFrames ?? 0) + 1;
              if (!shotTaken) toggle = false;
            }
          } else if (loading && !shotTaken && !wantFind) {
            const m = await shot(d, mode, "loading", true, 0);
            if (m?.loading) (shotTaken = true), (world.loadingFrames = (world.loadingFrames ?? 0) + 1);
            if (shotTaken && !findShot) toggle = true;
          }
          await app.until(`!window.__drift.state().loading`, 60_000).catch(() => notes.push(`${d.name} ${mode}: long chat still loading past 60s`));
          await wait(700);
          const now = await app.run(`window.__drift.state()`);
          const d1 = await app.run(`window.__drift.done()`);
          if (now.inLog) found.push(`${d.name} ${mode}: a loading or error line inside the transcript's log`);
          if (now.n > was.n && d1) {
            drift.push(d1.worst);
            if (d1.missing) found.push(`${d.name} ${mode}: the bubble held went missing as older messages landed`);
          }
          still = now.top <= 1 && now.n === was.n && !now.loading ? still + 1 : 0;
          if (toggle !== null) {
            const on = toggle;
            toggle = null;
            await step(`${d.name} ${mode} find`, () => setFind(on));
            await wait(300);
          }
        }
        measured[`${d.name}-${mode}-long-drift`] = drift;
        if (!drift.length) found.push(`${d.name} ${mode}: no load landed while scrolled up in the long chat`);
        const worst = Math.max(0, ...drift);
        if (worst > 1) found.push(`${d.name} ${mode}: in the long chat a bubble on screen moved ${worst}px as older messages landed above it`);
        await app.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        if (!shotTaken) {
          notes.push(`${d.name} ${mode}: every load landed before its frame; no Loading earlier frame here`);
          rmSync(join(out, `${d.name}-${mode === "ink" ? "dark" : "light"}-loading.png`), { force: true });
        }
        if (!findShot) {
          notes.push(`${d.name} ${mode}: no load under way with Find open; no Find-open loading frame here`);
          rmSync(join(out, `${d.name}-${mode === "ink" ? "dark" : "light"}-find-loading.png`), { force: true });
        }
        // Find closed again, so the rest of the scene is as it was.
        await step(`${d.name} ${mode} find`, () => setFind(false));
        // At least three screens of messages once all of it is read (messages that came in one turn share a bubble).
        const size = await app.run(`(() => { const t = document.querySelector('section.cc .trx'); return { bubbles: t.querySelectorAll('.bu').length, screens: Math.round((t.scrollHeight / t.clientHeight) * 10) / 10 }; })()`);
        measured[`${d.name}-${mode}-long-size`] = size;
        // Three screens of history is the scene's: a tall frame (iPad portrait, 1194px) holds more of it at once, and
        // the hub caps what a thread may send, so each frame's count is said and the least is held at the end.
        world.longScreens = Math.max(world.longScreens ?? 0, size.screens);
        if (size.screens < 3) notes.push(`${d.name} ${mode}: the long chat is ${size.screens} screens on this frame`);
      });
  }
}

if (!world.loadingFrames) found.push("no frame of Loading earlier taken on any device");
if (!world.findFrames) found.push("no frame of Loading earlier with Find open taken on any device");
if (!((world.longScreens ?? 0) >= 3)) found.push(`the long chat is ${world.longScreens ?? 0} screens at most, under 3`);

writeFileSync(join(out, "notes.json"), J({ found, notes, measured }, null, 2));
console.log(`channel-chat-owner-shots: ${found.length} found, ${notes.length} notes`);
for (const f of found) console.log(`FOUND ${f}`);
for (const n of notes) console.log(`NOTE ${n}`);
for (const [k, v] of Object.entries(measured)) if (k !== "seed") console.log(`MEASURED ${k} ${J(v)}`);
await app.close();
// Printed last, so the job's kept output (its newest 512 KiB) holds them: the dark frames, and the light chat's.
if (process.env.SHOTS_PRINT === "1") {
  const dir = join(out, "webp");
  const names = existsSync(dir) ? (await import("node:fs")).readdirSync(dir).filter((f) => /-dark-|-light-chat/.test(f)).sort() : [];
  for (const f of names) console.log(`SHOT ${f} ${readFileSync(join(dir, f)).toString("base64")}`);
}
process.exit(found.length ? 1 : 0);
