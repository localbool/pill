// A group's chat on iMessage in the demo hub, for the browser runs that look at who wrote what in it
// (group-chat-visuals.test.mjs, group-chat-visuals-shots.mjs), and a request's held picture opened. The chat: a group of Noor, Jordan and the owner, and a thread of
// theirs whose messages the demo's node writes into its transcript (`POST /__demo/say`), each with who sent it, as a
// node writes what comes in on a line. No turn is woken: nothing waits for a slot, and nothing answers in between.

import { NOOR } from "../demo/seed.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const OWNER = "+1 415 555 0100";
const JORDAN = "+1 415 555 0187";
export const GROUP_NAME = "Lisbon trip";
/** Who writes, in order: Noor twice (one cluster), then a new speaker each time. */
export const SAID = [
  [NOOR.address, "Has anyone booked the flights yet?"],
  [NOOR.address, "I can do Thursday or Friday"],
  [JORDAN, "Friday works for me"],
  [OWNER, "Same, any time after 10"],
  [NOOR.address, "Perfect, Friday it is"],
  [JORDAN, "I'll look for somewhere to stay near the river"],
];

/** Seeds the group and its chat; answers its contact's id. Throws with what went wrong. */
export async function seedGroupChat(app) {
  const hub = app.hub;
  cmd(hub, "contact.add", { name: GROUP_NAME, addresses: [{ channel: "iMessage", address: "group:lisbon", kind: "group_id" }] });
  const group = rows(hub, "contact").find((c) => c.name === GROUP_NAME)?.id;
  if (!group) throw new Error("the group was not added");
  cmd(hub, "assistant.contact.set_tier", { contact: group, access: { tier: "trusted" } });
  const member = (address, name) => ({ channel: "iMessage", address, kind: "phone", name });
  // On This Mac, as Noor's conversation is (demo/seed.mjs `chats`).
  const place = rows(hub, "place").find((p) => p.name === "This Mac")?.id;
  if (!place) throw new Error("the demo has no This Mac");
  cmd(hub, "assistant.contact.update", { contact: group, runs_at: `place:${place}`, member_names: [member(NOOR.address, "Noor"), member(JORDAN, "Jordan")] });
  cmd(hub, "thread.create", { title: GROUP_NAME, harness: "claude-code", place, origin: { kind: "channel", channel: "iMessage", contact: group } });
  const thread = rows(hub, "thread").find((t) => t.origin?.contact === group)?.id;
  if (!thread) throw new Error("the group's thread was not made");
  const entries = SAID.map(([address, text]) => ({ kind: "message", from: { kind: "thread", thread }, text, via: "iMessage", via_from: { kind: "phone", address } }));
  const r = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries }) });
  if (!r.ok) throw new Error(`the node did not write the chat: ${r.status} ${(await r.text()).slice(0, 300)}`);
  return group;
}

/** Opens the group's chat and waits for the whole of it. */
export async function openGroupChat(app, group) {
  await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(group)} } })`);
  const want = SAID.map(([, t]) => t);
  await app.until(`(() => { const said = [...document.querySelectorAll('.s10k .trx .bu')].map((b) => b.textContent.trim()); return ${J(want)}.every((t) => said.some((s) => s.includes(t))); })()`, 60_000);
}

/** Each cluster that follows another with no day or time between: the gap over it, and its name against the time over it. */
export const CLUSTERS = `(() => [...document.querySelectorAll('.s10k .cccol>.rn+.rn')].map((rn) => {
  const over = rn.previousElementSibling;
  const a = over.getBoundingClientRect();
  const b = rn.getBoundingClientRect();
  const by = rn.querySelector(':scope>.by');
  const time = over.querySelector(':scope>.chts');
  const t = time?.getBoundingClientRect();
  const n = by?.getBoundingClientRect();
  const cs = time && getComputedStyle(time);
  return {
    name: by?.querySelector('[aria-hidden]')?.textContent ?? null, cont: rn.hasAttribute('data-cont'), gap: Math.round((b.top - a.bottom) * 10) / 10,
    time: time ? { shown: cs.opacity, floats: cs.position === 'absolute', toName: Math.round(((n ?? b).top - t.bottom) * 10) / 10 } : null,
  };
}))()`;

/** Moves a real mouse onto the bubble that ends the cluster over a named one, and waits for its time to be drawn. */
export async function hoverOverName(app, which = 0) {
  const at = await app.run(`(() => {
    const runs = [...document.querySelectorAll('.s10k .cccol>.rn+.rn')].filter((rn) => rn.querySelector(':scope>.by') && !rn.hasAttribute('data-cont') && rn.previousElementSibling.querySelector(':scope>.chts'));
    const rn = runs[${which}]; if (!rn) return null;
    const bu = [...rn.previousElementSibling.querySelectorAll(':scope>.bu')].at(-1);
    bu.scrollIntoView({ block: 'center' });
    const r = bu.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: rn.querySelector('.by [aria-hidden]').textContent, count: runs.length };
  })()`);
  if (!at) return null;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await app.until(`(() => { const t = document.querySelector('.s10k .rn:hover>.chts'); return !!t && getComputedStyle(t).opacity === '1'; })()`, 5_000);
  const seen = await app.run(`(() => {
    const over = document.querySelector('.s10k .rn:hover');
    const t = over.querySelector(':scope>.chts').getBoundingClientRect();
    const n = over.nextElementSibling.querySelector(':scope>.by').getBoundingClientRect();
    return { time: over.querySelector(':scope>.chts').textContent.trim(), bubbleBottom: over.getBoundingClientRect().bottom, timeTop: t.top, timeBottom: t.bottom, nameTop: n.top, clear: Math.round((n.top - t.bottom) * 10) / 10 };
  })()`);
  return { ...at, ...seen };
}

/**
 * Presses Show photo on the request on screen and stands a real-sized picture in for the stand-in's own (one pixel),
 * then scrolls until its name is clear of the phone's foot. Answers its name, whether that is in full view, and its size.
 */
export async function openHeldPhoto(app) {
  await app.run(`document.querySelector('.asx .abub.aatt .btn').click()`);
  await app.until(`!!document.querySelector('.asx .abub.aatt .aph img')`, 10_000);
  await app.run(`(async () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 800;
    const g = c.getContext('2d');
    const box = (x, y, w, h, fill, r = 0) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
    const sky = g.createLinearGradient(0, 0, 0, 800); sky.addColorStop(0, '#8fb4cf'); sky.addColorStop(1, '#d9cdb8');
    g.fillStyle = sky; g.fillRect(0, 0, 1200, 800);
    box(0, 560, 1200, 240, '#6d6a66'); box(90, 200, 300, 380, '#a7775c'); box(420, 120, 360, 460, '#8c8f94');
    for (let i = 0; i < 12; i++) box(455 + (i % 3) * 105, 160 + Math.floor(i / 3) * 95, 70, 60, '#c9d8e2', 6);
    box(700, 430, 400, 270, '#f3efe4', 18); box(700, 430, 400, 64, '#2f5d8a', 18);
    g.fillStyle = '#fff'; g.font = '600 34px sans-serif'; g.fillText('PARKING PERMIT', 740, 474);
    g.fillStyle = '#26241f'; g.font = '700 74px sans-serif'; g.fillText('B-14', 740, 600); g.font = '400 30px sans-serif'; g.fillText('Valid to 31 Dec', 740, 656);
    const img = document.querySelector('.asx .abub.aatt .aph img');
    img.src = c.toDataURL('image/png');
    await img.decode();
  })()`);
  return app.run(`(() => {
    const cap = document.querySelector('.asx .abub.aatt .aph figcaption');
    const pane = document.querySelector('.asx .adp');
    // Every corner of the name, and 8px under it, is the name's own bubble: nothing covers or cuts it.
    const clear = () => { const r = cap.getBoundingClientRect(); const own = cap.closest('.abub'); return [[r.left + 2, r.top + 2], [r.right - 2, r.top + 2], [r.left + 2, r.bottom + 7], [r.right - 2, r.bottom + 7]].every(([x, y]) => own.contains(document.elementFromPoint(x, y))); };
    cap.scrollIntoView({ block: 'end' });
    for (let i = 0; i < 40 && !clear(); i++) pane.scrollTop += 12;
    const img = document.querySelector('.asx .abub.aatt .aph img').getBoundingClientRect();
    return { name: cap.textContent.trim(), clear: clear(), width: Math.round(img.width), height: Math.round(img.height) };
  })()`);
}
