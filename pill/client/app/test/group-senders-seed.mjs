// A Telegram group whose people the line knows by numeric user ids, in the demo hub: who wrote what, as a node writes it
// in the group's thread (`via_from`, `sender_name`). For group-sender-ids.test.mjs and pictures of the same chat. Open
// the app with the built-in channel plugins (`openApp({ plugins: true })`); nothing real is reached.

import { cmd, rows } from "./deliverables-seed.mjs";

/** The provider's ids given here: none may be on screen, on hover, or said to a screen reader. */
export const SENDER_IDS = /71234567\d\d|user:5550777/;

/** The group, its thread and its messages. Returns the group's contact id. */
export async function seedSenders(app) {
  const hub = app.hub;
  const LINE = "Telegram";
  // Said by the page, as the member pastes a token: the hub's own CLI takes no secret in its arguments.
  await app.until(`typeof __pill !== 'undefined' && __pill.the().status.caughtUp`, 30_000);
  const add = { name: LINE, plugin: "dev.pill.telegram", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "bot_token", value: "1:tg-a" }], assistant: false };
  const added = await app.run(`__pill.the().send("channel.add", ${JSON.stringify(add)}).answer.then((a) => ({ ok: a.ok, reason: a.reason ?? '' }))`);
  if (!added.ok) throw new Error(`channel.add: ${JSON.stringify(added)}`);
  cmd(hub, "contact.add", { name: "Gym", addresses: [{ channel: LINE, address: "-100777", kind: "group_id" }] });
  const gym = rows(hub, "contact").find((c) => c.name === "Gym").id;
  const place = rows(hub, "place").find((p) => p.name === "This Mac").id;
  cmd(hub, "assistant.contact.set_tier", { contact: gym, access: { tier: "trusted" } });
  // Everyone who writes is one of its people, as the hub keeps them once they have. A person is kept once named, and
  // stays when the name is cleared: only Coach keeps the one given.
  const person = ([address, kind], name) => ({ channel: LINE, address, kind, name });
  const people = [["7123456701", "user_id"], ["7123456702", "user_id"], ["7123456704", "user_id"], ["7123456703", "user_id"], ["@kai", "username"], ["user:5550777", "user_id"]];
  cmd(hub, "assistant.contact.update", { contact: gym, runs_at: `place:${place}`, member_names: people.map((p) => person(p, p[0] === "7123456703" ? "Coach" : "x")) });
  cmd(hub, "assistant.contact.update", { contact: gym, member_names: people.filter((p) => p[0] !== "7123456703").map((p) => person(p, "")) });
  cmd(hub, "thread.create", { title: "Gym", harness: "claude-code", origin: { kind: "channel", channel: LINE, contact: gym }, place });
  const thread = rows(hub, "thread").find((t) => t.origin?.kind === "channel" && t.origin.contact === gym).id;
  const wrote = (address, text, sender_name, kind = "user_id") => ({ kind: "message", from: { kind: "thread", thread }, via: LINE, text, via_from: { kind, address }, ...(sender_name ? { sender_name } : {}) });
  const entries = [
    wrote("7123456701", "Leg day tomorrow, who's in?", "Rami"),
    wrote("7123456702", "I can do 7am"),
    wrote("7123456704", "Same, see you there"),
    wrote("7123456703", "Warm up first, please"),
    wrote("@kai", "Bringing the bands", "Kai", "username"),
    wrote("user:5550777", "Running ten minutes late", "Lena"),
  ];
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: JSON.stringify({ thread, entries }) }).then((r) => r.json());
  if (!said.ok) throw new Error(`say: ${JSON.stringify(said)}`);
  return gym;
}
