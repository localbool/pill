// A tab waiting on a channel's pairing (`channel.pair_finish`, held by the
// hub up to 20 s for the member's claim and asked again and again for the
// link's ten minutes) never holds up the other commands sent from the same
// device: Save, Enable or Remove are answered at once, through the real
// client and the real hub.
//
// The plugin is the legacy webhook fixture
// (crates/plugin/tests/fixtures/webhook-channel), copied,
// declaring pairing; its `pair_finish` waits for a `claim.json` the test
// writes in its data folder, as a bot waits for `/start`. Needs `node`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startLocal } from "../src/local.js";
import type { Answer } from "../src/protocol.js";
import { PILL, until } from "./hub.js";
import { RealHub } from "./real.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };
const LINE = "Pairing line";

/** The legacy webhook fixture, copied whole (attaching probes its webhook samples too), offering pairing. */
function pairingPlugin(dir: string): string {
  const from = join(PILL, "crates/plugin/tests/fixtures/webhook-channel");
  const to = join(dir, "pairing-channel");
  cpSync(from, to, { recursive: true });
  const handlers =
    "const handlers = {\n" +
    '  async pair_start() { return { show: { kind: "link", value: "https://pair.example/start?nonce=n-1", code: "/start n-1" } }; },\n' +
    '  async pair_finish() { const file = `${config.data_dir}/claim.json`; for (let i = 0; i < 100; i++) { try { const claim = readFileSync(file, "utf8"); unlinkSync(file); return JSON.parse(claim); } catch {} await new Promise((done) => setTimeout(done, 100)); } return { paired: false }; },\n';
  const main = readFileSync(join(from, "main.mjs"), "utf8")
    .replace("import { createWriteStream,", "import { unlinkSync, createWriteStream,")
    .replace("const handlers = {\n", handlers);
  assert.ok(main.includes("unlinkSync, createWriteStream") && main.includes("async pair_finish"), "the template was patched");
  writeFileSync(join(to, "main.mjs"), main);
  const manifest = JSON.parse(readFileSync(join(from, "pill-plugin.json"), "utf8"));
  manifest.features = ["pairing"];
  writeFileSync(join(to, "pill-plugin.json"), JSON.stringify(manifest));
  return to;
}

test("a held pairing wait never holds up the device's other commands", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pill-pairing-lane-"));
  const hub = await RealHub.start(dir, { PILL_HUB_HOOKS: "127.0.0.1:0", PILL_HUB_HOOKS_URL: "https://hub.example", PILL_HUB_PAIR_POLL_MS: "20000" });
  try {
    for (const [name, value] of [["pairing/token", "a-token"], ["pairing/webhook", "a-webhook-secret"]]) {
      const kept = hub.cli(["get", "secret", JSON.stringify({ name, value })]);
      assert.equal(kept.ok, true, JSON.stringify(kept));
    }
    hub.cmd("plugin.attach", { kind: "channel", path: pairingPlugin(dir) });
    hub.cmd("channel.add", {
      name: LINE,
      plugin: "dev.example.channel",
      secrets: [
        { name: "token", secret_ref: "pairing/token" },
        { name: "webhook", secret_ref: "pairing/webhook" },
      ],
    });
    // Running once the hub gives a link for it.
    const linked = () => {
      try {
        return hub.cli(["cmd", "channel.pair_start", JSON.stringify({ channel: LINE })]).ok === true;
      } catch {
        return false; // refused: not running yet
      }
    };
    await until(linked, 60_000, "the channel running");

    const { token } = hub.device("A laptop");
    const { pill, close } = await startLocal({ url: hub.url, token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const start = await pill.send("channel.pair_start", { channel: LINE }).answer;
      assert.equal(start.ok, true, JSON.stringify(start));

      // The wait for his claim, held by the hub, as the Connect step asks it.
      let finish: Answer | null = null;
      void pill.send("channel.pair_finish", { channel: LINE }).answer.then((answer) => (finish = answer));
      await new Promise((done) => setTimeout(done, 500));
      assert.equal(finish, null, "a pending finish is held");

      // Save, Enable, Remove meanwhile: answered at once, not after the hold.
      const asked = Date.now();
      const [made, added] = await Promise.all([
        pill.send("project.create", { name: "Made while pairing waits" }).answer,
        pill.send("harness.add", { name: "a-harness", version: "1" }).answer,
      ]);
      const took = Date.now() - asked;
      assert.equal(made.ok, true, JSON.stringify(made));
      assert.equal(added.ok, true, JSON.stringify(added));
      assert.ok(took < 5_000, `answered only after ${took} ms, behind the held finish`);
      assert.equal(finish, null, "the finish is still held");

      // He taps the link: the held finish answers paired.
      for (const folder of readdirSync(join(hub.data, "channels"))) {
        writeFileSync(join(hub.data, "channels", folder, "claim.json"), JSON.stringify({ paired: true, member_address: { kind: "username", address: "@owner" }, label: "The owner" }));
      }
      await until(() => finish !== null, 30_000, "the finish answering");
      const paired = finish as Answer | null;
      assert.ok(paired?.ok, JSON.stringify(paired));
      if (paired?.ok) {
        assert.equal(paired.output.kind, "channel_paired");
        assert.equal(paired.output.paired, true);
      }
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
