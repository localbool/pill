// What a client deflates on its way up (`wire.ts`): a long command or read, when that makes it smaller, as the hub's own
// `codec.rs` writes and reads it; and what it never does: a frame that may carry a secret, whose size would say
// something of it. The hub's half is the real one: the stand-in (`pill-sync`'s feed over the real record) reads them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

import { ALWAYS_SECRET, SECRET_ARGS } from "../src/disk.js";
import { FLAG_BINARY, FLAG_DEFLATE, VERSION, writeFrame } from "../src/frames.js";
import type { ClientFrame, Row } from "../src/frames.js";
import { startLocal } from "../src/local.js";
import { DEFLATE_MOST, DEFLATE_OVER, encode, inflate, mayDeflate } from "../src/wire.js";
import { PILL, StandIn, until } from "./hub.js";

const decoder = new TextDecoder();
/** Text that deflates well, `n` characters of it. */
const prose = (n: number) => "a line of a pasted log, much like the one before it\n".repeat(Math.ceil(n / 52)).slice(0, n);
const LONG = prose(8_000);

const cmd = (name: string, args: Record<string, unknown>) => ({ t: "cmd", id: "c1", name, args }) as unknown as ClientFrame;
const read = (name: string, args: Record<string, unknown>) => ({ t: "get", req: 1, what: "read", name, args }) as unknown as ClientFrame;

/** It goes as it is: no flag, and the JSON's own bytes. */
function plain(frame: ClientFrame, why: string) {
  const bytes = encode(frame);
  assert.deepEqual([bytes[0], bytes[1]], [VERSION, 0], why);
  assert.equal(decoder.decode(bytes.subarray(2)), writeFrame(frame), why);
}

test("a long command or read is deflated, smaller, and inflates to the same JSON here and by zlib", () => {
  for (const frame of [cmd("thread.send", { thread: "thr_1", text: LONG }), cmd("wiki.write", { slug: "a", body: `${LONG} é 漢 🙂` }), read("recall.ask", { question: LONG })]) {
    const text = writeFrame(frame);
    const bytes = encode(frame);
    assert.deepEqual([bytes[0], bytes[1]], [VERSION, FLAG_DEFLATE]);
    assert.ok(bytes.length < Buffer.byteLength(text) / 4, `${bytes.length} of ${text.length}`);
    assert.equal(decoder.decode(inflate(bytes.subarray(2))), text);
    assert.equal(inflateRawSync(bytes.subarray(2)).toString("utf8"), text, "raw DEFLATE, ended");
    assert.equal(bytes.byteLength, bytes.buffer.byteLength, "a buffer of its own");
  }
});

test("only from 512 bytes of JSON, only when smaller, and only as large as a hub inflates", () => {
  const of = (n: number) => {
    const empty = writeFrame(cmd("thread.send", { text: "" })).length;
    return cmd("thread.send", { text: "x".repeat(n - empty) });
  };
  assert.equal(writeFrame(of(DEFLATE_OVER)).length, DEFLATE_OVER);
  plain(of(DEFLATE_OVER - 1), "a byte short");
  assert.equal(encode(of(DEFLATE_OVER))[1], FLAG_DEFLATE);
  // Every character once: nothing to gain, so as it is.
  const once = String.fromCodePoint(...Array.from({ length: 900 }, (_, i) => 0x4e00 + ((i * 7919) % 20_000)));
  const frame = cmd("thread.send", { text: once });
  const bytes = encode(frame);
  assert.ok(bytes.length <= Buffer.byteLength(writeFrame(frame)) + 2, "never larger");
  // Past what a hub inflates to: as it is, so the relay's bound refuses it here rather than the hub closing the line.
  plain(cmd("thread.send", { text: "x".repeat(DEFLATE_MOST) }), "too large to inflate");
});

test("a file's bytes stay as they are on a binary line, and are deflated as base64 on any other", () => {
  const data = new Uint8Array(4_000).fill(7);
  const upload = cmd("attachment.upload", { upload_id: "ul_1", offset: 0, name: LONG, data });
  assert.equal(encode(upload, true)[1], FLAG_BINARY, "never both");
  const other = encode(upload);
  assert.equal(other[1], FLAG_DEFLATE);
  assert.equal(JSON.parse(decoder.decode(inflate(other.subarray(2)))).args.data, Buffer.from(data).toString("base64"));
});

test("a frame that may carry a secret is never deflated, however long", () => {
  const frames: Array<[string, unknown]> = [
    ["hello", { t: "hello", token: "pd_1", tails: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`thr_${i}`, i])) }],
    ["pair", { t: "pair", token: "pd_1", name: LONG }],
    ["secret_intake get_spec", { t: "secret_intake", op: "get_spec", token: LONG }],
    ["secret_intake submit", { t: "secret_intake", op: "submit", token: "sit_1", payload: LONG }],
    ["register_push", { t: "register_push", provider: "apns", device_token: LONG, push_public_key: "k" }],
    ["a kind not known", { t: "zz_new", text: LONG }],
  ];
  for (const name of [...ALWAYS_SECRET, "vault.anything_new", "secret.anything_new", "ask.answer", "ask.answer_many"]) frames.push([name, cmd(name, { note: LONG })]);
  for (const name of ["secrets.list", "secret.history", "vault.anything_new"]) frames.push([name, read(name, { note: LONG })]);
  // Any other command or read with a field a secret goes in, at any depth.
  for (const key of [...SECRET_ARGS, "secrets", "env", "headers", "Authorization"]) {
    frames.push([`${key}`, cmd("some.command", { note: LONG, [key]: { A: "x" } })]);
    frames.push([`${key}, deeper`, cmd("some.command", { note: LONG, list: [{ of: { [key]: "x" } }] })]);
    frames.push([`${key} of a read`, read("some.read", { note: LONG, [key]: "x" })]);
  }
  // Commands whose `key` is a pasted key, and an integration's sign-in steps, which carry codes.
  for (const name of ["account.add", "api_provider.add", "api_provider.update", "dictation.set_transcription", "sandbox_provider.add", "plugin.attach"]) frames.push([name, cmd(name, { note: LONG, key: "sk-1" })]);
  for (const name of ["integration.owner_step", "integration.owner_step_input", "integration.owner_step_start"]) frames.push([name, cmd(name, { note: LONG })]);
  frames.push(["channel.add", cmd("channel.add", { note: LONG, secrets: [{ name: "TOKEN", value: "x" }] })]);
  for (const [why, frame] of frames) {
    assert.equal(mayDeflate(frame as ClientFrame), false, why);
    plain(frame as ClientFrame, why);
  }
  // The same fields empty hold none.
  assert.equal(mayDeflate(cmd("some.command", { note: LONG, token: null, secret: "" })), true);
});

test("the names guarded here are the hub's own (`pill_proto::vault`)", () => {
  const vault = readFileSync(join(PILL, "crates/proto/src/vault.rs"), "utf8");
  const reads = readFileSync(join(PILL, "crates/proto/src/reads.rs"), "utf8");
  const body = (of: string) => new RegExp(`pub fn ${of}\\(name: &str\\) -> bool \\{([^}]*)\\}`).exec(vault)?.[1] ?? assert.fail(`no ${of}`);
  const said = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  const commands = said(body("guarded_command"));
  assert.ok(commands.includes("vault.") && commands.includes("ask.answer"), commands.join());
  for (const name of commands) assert.equal(mayDeflate(cmd(name.endsWith(".") ? `${name}x` : name, { note: LONG })), false, name);
  const history = /SECRET_HISTORY_READ: &str = "([^"]+)"/.exec(reads)?.[1];
  assert.ok(history && body("guarded_read").includes("SECRET_HISTORY_READ"));
  for (const name of [...said(body("guarded_read")), history]) assert.equal(mayDeflate(read(name, { note: LONG })), false, name);
});

test("the real feed reads a deflated command: a long message arrives whole, and one deflated beside plain ones in order", async () => {
  const hub = await StandIn.start();
  try {
    const thread = (await hub.ask("thread", { title: "A thread" })).id as string;
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, waitFirst: 20, waitMost: 200, dialMost: 1_000 });
    try {
      await pill.until((s) => s.caughtUp);
      const texts = ["short", `${prose(200_000)} é 漢 🙂`, "short again", prose(600)];
      assert.deepEqual(texts.map((text) => encode(cmd("thread.send", { thread, text }))[1]), [0, FLAG_DEFLATE, 0, FLAG_DEFLATE]);
      const answers = await Promise.all(texts.map((text) => pill.send("thread.send", { thread, text }).answer));
      assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
      const queued = async () => {
        const rows = (await hub.ask("copy")).rows.threads as Array<{ kind: string; row: Row }>;
        return (rows.find((r) => r.kind === "thread" && r.row.id === thread)?.row.queued as Row[]).map((m) => String(m.text));
      };
      await until(async () => (await queued()).length === texts.length, 5_000, "every message kept");
      const kept = await queued();
      // A long text may be kept cut in the row: what is there is what was sent.
      kept.forEach((text, i) => assert.ok(text === texts[i] || (text.length > 100 && texts[i]!.startsWith(text.slice(0, 100))), `message ${i}: ${text.length} of ${texts[i]!.length}`));
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
