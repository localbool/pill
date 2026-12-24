// PillBench's channel plugin: a synthetic, inbound-only messaging line for
// bench worlds (kit/seed.mjs), so the golden seed's Contact writes in the
// way a real one does (webhook → `received` → hub.channel_received → the
// Contact's own tagged conversation). Modeled on the plugin crate's
// webhook-channel fixture (docs/plugins/channel.md, protocol spec 2), with
// no dependency on crates/: staged and Docker bench folders carry it at a
// constant path. It reaches no provider: `send` is accepted and dropped,
// `fetch_media` refuses. JSON-RPC 2.0, one message per line on stdin and
// stdout; stderr is the log.

import { StringDecoder } from "node:string_decoder";

let config = null;
const seen = new Set();

const line = (message) => JSON.stringify(message).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029")) + "\n";
const write = (message) => process.stdout.write(line(message));
const notify = (method, params) => write({ jsonrpc: "2.0", method, params });

class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const VOICES = [
  { id: "warm", name: "warm" },
  { id: "direct", name: "direct" },
];
const VOICE_IDS = new Set(VOICES.map((v) => v.id));

const handlers = {
  async configure(params) {
    config = params;
    return {};
  },
  async health() {
    if (!config?.secrets?.token) return { state: "needs_setup", reason: "the token is not set" };
    return { state: "ok" };
  },
  async list_voices() {
    return { voices: VOICES };
  },
  // Nothing leaves a bench world: an outbound message is accepted and dropped.
  async send({ parts = [], idempotency_key, voice }) {
    if (config?.check_only) throw new Failure(1005, "configured only to check the keys: nothing is sent");
    if (voice !== undefined && voice !== null && !VOICE_IDS.has(voice)) {
      throw new Failure(1004, `unknown voice: ${voice}`);
    }
    for (const part of parts) {
      if (!["text", "typing", "image", "file", "speech"].includes(part.kind)) {
        throw new Failure(-32601, `this channel does not send ${part.kind}`);
      }
      if (part.kind === "speech" && part.voice !== undefined && part.voice !== null && !VOICE_IDS.has(part.voice)) {
        throw new Failure(1004, `unknown voice: ${part.voice}`);
      }
    }
    return { id: `pillbench-${idempotency_key ?? Date.now()}`, state: "accepted" };
  },
  async resolve() {
    return { reachable: true };
  },
  async fetch_media() {
    throw new Failure(1004, "the PillBench channel keeps no media");
  },
  // A posted message, already verified by the hub (`x-secret` equals the webhook secret). The body is base64.
  async webhook({ body }) {
    const posted = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    if (posted.type === "message") {
      if (posted.id && seen.has(posted.id)) return { status: 200 };
      if (posted.id) seen.add(posted.id);
      notify("received", {
        from: { kind: "username", address: posted.from },
        parts: posted.text ? [{ kind: "text", text: posted.text }] : [],
        at: posted.at ?? Date.now(),
        id: posted.id,
        conversation: { kind: "direct" },
        event: "message",
        transport: "rich",
      });
    }
    return { status: 200 };
  },
  async stop() {
    setImmediate(() => process.exit(0));
    return {};
  },
};

// One message to a line, ended by "\n" alone (a trailing "\r" dropped), decoded as UTF-8 across chunks.
const decoder = new StringDecoder("utf8");
let pending = "";
let ended = false;
const handle = async (text) => {
  let message;
  try {
    message = JSON.parse(text.endsWith("\r") ? text.slice(0, -1) : text);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) return write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `${message.method} is not something this plugin does` } });
  try {
    write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) });
  } catch (error) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: error.code ?? 1004, message: String(error.message ?? error) } });
  }
};
process.stdin.on("data", (chunk) => {
  const text = pending + decoder.write(chunk);
  const lines = text.split("\n");
  pending = lines.pop();
  for (const l of lines) handle(l);
});
const end = () => {
  if (ended) return;
  ended = true;
  const rest = pending + decoder.end();
  if (rest) handle(rest);
  process.exit(0);
};
process.stdin.on("end", end);
process.stdin.on("close", end);
