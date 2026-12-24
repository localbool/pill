// A channel plugin for pill.dev, to copy and change. The specification is
// docs/plugins/channel.md (protocol spec 2); `pill plugin test <this folder>`
// checks it.
//
// pill.dev runs this program once per configured channel and speaks
// JSON-RPC 2.0 with it: one message per line on standard input (calls) and
// standard output (answers and notifications). Standard error is the log.
// It reaches the network only through the proxy pill.dev gives it, and only
// the hosts pill-plugin.json lists; Node's fetch uses that proxy when
// NODE_USE_ENV_PROXY=1, which pill.dev sets.
//
// Spec 2 in short:
// - `received` names its conversation ({kind: "direct"} or {kind: "group",
//   key, name, participants}), what it is (`event`: message, reaction, edit,
//   unsend), how it travelled (`transport`: rich or basic) and each file by an
//   opaque `media_ref`. pill.dev never fetches a file itself: it calls
//   `fetch_media` and this plugin downloads it, through its own proxy, into
//   the file pill.dev names.
// - `send` carries `conversation`, `reply_to` and an `idempotency_key`: the
//   same key is the same message, so never send one twice. Files come as
//   parts with a `path` to upload. Answer {id, state: "accepted"|"uncertain"}.
// - `typing` ({conversation, from, on, at}) lets pill.dev wait while someone
//   is still typing; pill.dev owns the timer.
// - `configure` with `check_only: true` is a check of what a member pasted,
//   before it is kept (pill-plugin.json declares `capabilities.check_only`).
//   Then validate the settings and secrets and answer `health` with one real
//   call to the provider, and nothing else: start no poller or stream, write
//   no state and send nothing. The folder it is given is thrown away after.
//
// Replace each "your provider" part with calls to the provider's API.

import { StringDecoder } from "node:string_decoder";
import { createWriteStream, lstatSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";

let config = null; // what `configure` gave: settings, secrets, own_address, webhook_url, data_dir, check_only

// A message as one line. JSON.stringify leaves U+2028 and U+2029 raw in a
// string; escaped, a peer that splits lines as node:readline does reads the
// line whole too.
const line = (message) => JSON.stringify(message).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029")) + "\n";
function write(message) {
  process.stdout.write(line(message));
}
function notify(method, params) {
  write({ jsonrpc: "2.0", method, params });
}
class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Idempotency: keys already sent, kept in the plugin's own folder so a
// restart remembers them.
let sent = {};
function journal() {
  return join(config.data_dir, "sent.json");
}
function loadSent() {
  try {
    sent = JSON.parse(readFileSync(journal(), "utf8"));
  } catch {
    sent = {};
  }
}
function keep(key, id) {
  if (!key || config.check_only) return;
  sent[key] = id;
  const temp = journal() + ".tmp";
  writeFileSync(temp, JSON.stringify(sent));
  renameSync(temp, journal());
}

// Repeats: a provider retries webhooks, so each id is passed on once.
const seen = new Set();

const handlers = {
  // Settings and secrets arrive here, once. Keep secrets in memory only.
  async configure(params) {
    config = params;
    // A check: nothing kept, so nothing read back either. Start your
    // provider's poller or stream (if it has one) only past this line.
    if (config.check_only) return {};
    loadSent();
    return {};
  },

  // Required. Say whether the provider takes the key: ok, degraded,
  // failing (with a reason) or needs_setup.
  async health() {
    if (!config?.secrets?.token) return { state: "needs_setup", reason: "the API token is not set" };
    // Your provider: one cheap authenticated call, e.g.
    // const answer = await fetch(`${config.settings.base_url}/me`, { headers: { authorization: `Bearer ${config.secrets.token}` } });
    return { state: "ok" };
  },

  // Send each part to `to` (or the group `conversation.key`); answer with
  // the provider's id for it. The same idempotency key is the same message.
  async send({ to, parts, conversation, reply_to, idempotency_key }) {
    if (config?.check_only) throw new Failure(1005, "configured only to check the keys: nothing is sent");
    if (idempotency_key && sent[idempotency_key]) return { id: sent[idempotency_key], state: "accepted" };
    const target = conversation?.kind === "group" ? conversation.key : to.address;
    for (const part of parts) {
      if (part.kind === "text") {
        // Your provider: POST the text to `target`, threaded onto
        // `reply_to` where it can thread.
      } else if (part.kind === "typing") {
        // Your provider: show "typing" to `target`.
      } else if (part.kind === "image" || part.kind === "file") {
        // Your provider: upload the file at `part.path` (or the base64
        // `part.data`), then send it to `target`.
      } else {
        throw new Failure(-32601, `this channel does not send ${part.kind}`);
      }
    }
    const id = `example-${Date.now()}`;
    if (!parts.every((part) => part.kind === "typing")) keep(idempotency_key, id);
    void target;
    void reply_to;
    return { id, state: "accepted" };
  },

  // Whether an address exists and can be reached. pill.dev has already
  // checked its form against the manifest's pattern.
  async resolve({ address }) {
    return { reachable: true };
  },

  // A file this plugin named by `media_ref`: download it through the proxy
  // into `dest` (a file pill.dev made), stopping past `max_bytes`.
  async fetch_media({ media_ref, dest, max_bytes }) {
    const stat = lstatSync(dest, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Failure(-32602, "dest is not a plain file");
    // Your provider: resolve `media_ref` to its download address.
    const url = `${config.settings.base_url}/files/${encodeURIComponent(media_ref)}`;
    const answer = await fetch(url, { headers: { authorization: `Bearer ${config.secrets.token}` } });
    if (!answer.ok) throw new Failure(1004, `the provider answered ${answer.status}`);
    const declared = Number(answer.headers.get("content-length") ?? 0);
    if (declared > max_bytes) throw new Failure(1005, `the file is larger than ${max_bytes} bytes`);
    const out = createWriteStream(dest, { flags: "w" });
    let size = 0;
    try {
      for await (const chunk of answer.body) {
        size += chunk.length;
        if (size > max_bytes) throw new Failure(1005, `the file is larger than ${max_bytes} bytes`);
        if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    if (size > max_bytes) writeFileSync(dest, "");
    return { size, mime: answer.headers.get("content-type") ?? undefined };
  },

  // A webhook the provider posted, already verified by pill.dev with the
  // webhook secret. The body is base64. Turn each message into `received`.
  async webhook({ body }) {
    const posted = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    if (posted.type === "message") {
      if (posted.id && seen.has(posted.id)) return { status: 200 };
      if (posted.id) seen.add(posted.id);
      const parts = [];
      if (posted.text) parts.push({ kind: "text", text: posted.text });
      if (posted.file) {
        parts.push({
          kind: posted.file.mime?.startsWith("image/") ? "image" : "file",
          media_ref: posted.file.ref,
          mime: posted.file.mime,
          name: posted.file.name,
          size: posted.file.size,
        });
      }
      const conversation = posted.group
        ? {
            kind: "group",
            key: `group:${posted.group.id}`,
            name: posted.group.name,
            participants: (posted.group.members ?? []).map((address) => ({ kind: "username", address })),
          }
        : { kind: "direct" };
      notify("received", {
        from: { kind: "username", address: posted.from },
        parts,
        at: posted.at ?? Date.now(),
        id: posted.id,
        conversation,
        event: "message",
        transport: "rich",
      });
    } else if (posted.type === "typing") {
      notify("typing", {
        conversation: { kind: "direct" },
        from: { kind: "username", address: posted.from },
        on: Boolean(posted.on),
        at: posted.at ?? Date.now(),
      });
    }
    return { status: 200 };
  },

  async stop() {
    setImmediate(() => process.exit(0));
    return {};
  },
};

// JSON-RPC over stdio is one message to a line, ended by "\n" alone (an
// "\r" before it is dropped). node:readline also ends a line at a lone "\r"
// and at U+2028 and U+2029, which JSON allows raw inside a string: it cut
// such a message in two, neither half parsed, and its request waited for
// an answer that never came. Bytes are decoded as UTF-8 across chunks, so a
// character split between two chunks arrives whole.
function readLines(stream, onLine, onEnd) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let ended = false;
  const emit = (got) => onLine(got.endsWith("\r") ? got.slice(0, -1) : got);
  stream.on("data", (chunk) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let start = 0;
    let at;
    while ((at = text.indexOf("\n", start)) !== -1) {
      const got = pending + text.slice(start, at);
      pending = "";
      start = at + 1;
      emit(got);
    }
    pending += text.slice(start);
  });
  const end = () => {
    if (ended) return;
    ended = true;
    const rest = pending + decoder.end();
    pending = "";
    if (rest) emit(rest);
    onEnd?.();
  };
  stream.on("end", end);
  stream.on("close", end);
}

readLines(process.stdin, async (text) => {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  const handler = handlers[message.method];
  if (message.id === undefined) return; // a notification: none come this way yet
  if (!handler) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `${message.method} is not something this plugin does` } });
    return;
  }
  try {
    write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) });
  } catch (error) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: error.code ?? 1004, message: String(error.message ?? error) } });
  }
}, () => process.exit(0));
