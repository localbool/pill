// The smallest working workspace the lanes share: a harness, a model on it,
// an account that serves the model (no real key: the stand-in node runs every
// turn), written through the hub's own commands as client/app/demo/seed.mjs does.

import { entriesAfter, kindOf, lastSeqOf, madeId, waitTranscript } from "./hub.mjs";

export const MOCK = {
  harness: "Claude Code",
  model: "Sonnet 5.5",
  carries: { harnesses: [{ name: "Claude Code", installed: true, version: "1" }, { name: "Codex", installed: true, version: "1" }] },
};

/** Each command's answer, so a check can say exactly what was refused. */
export async function seedMinimal(hub) {
  const out = {};
  out.harness = await hub.cmd("harness.add", { name: MOCK.harness, version: "1" });
  out.model = await hub.cmd("model.add", { name: MOCK.model, names: { harnesses: [{ harness: MOCK.harness, name: "sonnet-5.5" }] }, efforts: ["Low", "Medium", "High"] });
  out.account = await hub.cmd("account.add", { name: "E2E Anthropic", kind: "key", format: "anthropic", address: "https://api.anthropic.invalid", credential: "e2e-not-a-key", models: { [MOCK.model]: "" } });
  return out;
}

export async function createProject(hub, name) {
  const out = await hub.cmd("project.create", { name });
  const id = madeId(out) ?? (await hub.rows("project")).find((r) => r.name === name)?.id ?? null;
  if (!id) throw new Error(`project.create ${name}: ${JSON.stringify(out).slice(0, 400)}`);
  return id;
}

export async function createThread(hub, project, title, extra = {}) {
  const out = await hub.cmd("thread.create", { project, title, harness: MOCK.harness, model: MOCK.model, ...extra });
  const id = madeId(out);
  if (!id) throw new Error(`thread.create ${title}: ${JSON.stringify(out).slice(0, 400)}`);
  return id;
}

/**
 * Sends a message and waits for the turn's own pieces (anything but the
 * member's `message`, numbered after the send) to reach the hub's transcript.
 */
export async function sendAndAwaitTurn(hub, thread, text, ms = 60_000) {
  const before = await lastSeqOf(hub, thread);
  const sent = await hub.cmd("thread.send", { thread, text });
  if (!sent.ok) throw new Error(`thread.send: ${JSON.stringify(sent).slice(0, 400)}`);
  const t0 = Date.now();
  const got = await waitTranscript(hub, thread, (entries) => entriesAfter(entries, before).some((e) => kindOf(e) !== "message"), ms, { after: before });
  return { ms: Date.now() - t0, entries: got.entries.length };
}
