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
// - Messages come in outbound: this plugin asks its provider for them
//   (`inbound: poll`, below) or keeps a socket open to it (`inbound:
//   socket`, for a provider that streams). Pill takes no webhooks: nothing
//   listens for the provider, and no public address is needed.
// - `backfill` ({since}) asks for what came in while the hub was away. It
//   answers every message since then, even ones the poller already passed
//   on: pill.dev drops a repeat by its id, and a message it had not yet
//   written down before a crash comes back this way.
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

let config = null; // what `configure` gave: settings, secrets, own_address, data_dir, check_only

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

// A file in the plugin's own folder, written whole or not at all: to a
// `.tmp` beside it first, then renamed over it.
function save(name, value) {
  if (config.check_only) return;
  const path = join(config.data_dir, name);
  writeFileSync(path + ".tmp", JSON.stringify(value));
  renameSync(path + ".tmp", path);
}
function load(name, fallback) {
  try {
    return JSON.parse(readFileSync(join(config.data_dir, name), "utf8"));
  } catch {
    return fallback;
  }
}

// Idempotency: keys already sent, kept in the plugin's own folder so a
// restart remembers them.
let sent = {};
function keep(key, id) {
  if (!key || config.check_only) return;
  sent[key] = id;
  save("sent.json", sent);
}

// Where the poller is up to: the provider's own cursor, kept in
// `cursor.json` so a restart neither replays nor skips. The ids the poller
// already passed on are kept in memory only, the newest SEEN_MOST of them,
// so a long-running poller never grows without end; after a restart the
// cursor (and pill.dev's own check of ids) keeps a message from coming twice.
const SEEN_MOST = 2000;
let cursor = { after: null };
const seen = new Set();
function remember(id) {
  seen.add(id);
  while (seen.size > SEEN_MOST) seen.delete(seen.values().next().value);
}
function loadCursor() {
  const kept = load("cursor.json", {});
  cursor = { after: kept && typeof kept === "object" ? (kept.after ?? null) : null };
  seen.clear();
}
function saveCursor() {
  save("cursor.json", { after: cursor.after });
}

// One of the provider's messages as `received`, or null for an event that
// is not a message. It only shapes: it neither checks nor marks `seen`. The
// shape below is the stand-in provider's: {type, id, from, text?, file?:
// {ref, mime, name, size}, group?: {id, name, members}, at}. Map your
// provider's onto it.
function formatMessage(event) {
  if (event?.type !== "message") return null;
  const parts = [];
  if (event.text) parts.push({ kind: "text", text: event.text });
  if (event.file) {
    parts.push({
      kind: event.file.mime?.startsWith("image/") ? "image" : "file",
      media_ref: event.file.ref,
      mime: event.file.mime,
      name: event.file.name,
      size: event.file.size,
    });
  }
  const conversation = event.group
    ? {
        kind: "group",
        key: `group:${event.group.id}`,
        name: event.group.name,
        participants: (event.group.members ?? []).map((address) => ({ kind: "username", address })),
      }
    : { kind: "direct" };
  return {
    from: { kind: "username", address: event.from },
    parts,
    at: event.at ?? Date.now(),
    id: event.id,
    conversation,
    event: "message",
    transport: "rich",
  };
}

// An event the poller (or your provider's stream) got, passed on to
// pill.dev: a message as `received`, once per id, and someone typing as
// `typing`. Typing is 1:1 only here, as the manifest's `features` say.
function deliver(event) {
  if (event?.type === "typing") {
    if (event.group) return;
    notify("typing", {
      conversation: { kind: "direct" },
      from: { kind: "username", address: event.from },
      on: Boolean(event.on),
      at: event.at ?? Date.now(),
    });
    return;
  }
  const received = formatMessage(event);
  if (!received) return;
  if (event.id && seen.has(event.id)) return;
  if (event.id) remember(event.id);
  notify("received", received);
}

// The poller: asks the provider for what came in after the cursor, every
// POLL_MS, one ask at a time. Started by `configure` (never for a check)
// and stopped by `stop`. Each start is a generation: an ask still in flight
// when the poller is stopped or started again finds its generation gone and
// changes nothing.
const POLL_MS = 5000;
let timer = null;
let stopped = false;
let pollGen = 0;
async function pollOnce(gen) {
  // Your provider: ask for the events after the cursor, e.g.
  //
  //   const after = cursor.after ? `?after=${encodeURIComponent(cursor.after)}` : "";
  //   const answer = await fetch(`${config.settings.base_url}/events${after}`, {
  //     headers: { authorization: `Bearer ${config.secrets.token}` },
  //   });
  //   if (answer.status === 401) {
  //     notify("health_changed", { state: "needs_setup", reason: "the provider refused the API token" });
  //     return;
  //   }
  //   if (!answer.ok) throw new Failure(1004, `the provider answered ${answer.status}`);
  //   const { events, next } = await answer.json();
  //
  // As shipped it asks nothing, so the conformance test and a check stay
  // offline.
  const events = [];
  const next = cursor.after;
  if (stopped || gen !== pollGen) return;
  for (const event of events) deliver(event);
  if (next !== cursor.after) {
    cursor.after = next;
    saveCursor();
  }
}
function schedule(gen) {
  if (stopped || gen !== pollGen) return;
  timer = setTimeout(async () => {
    try {
      await pollOnce(gen);
    } catch (error) {
      process.stderr.write(`poll: ${error?.message ?? error}\n`);
    }
    schedule(gen);
  }, POLL_MS);
  timer.unref?.();
}
function stopPolling() {
  stopped = true;
  pollGen += 1;
  if (timer) clearTimeout(timer);
  timer = null;
}

const handlers = {
  // Settings and secrets arrive here, once. Keep secrets in memory only.
  async configure(params) {
    stopPolling();
    config = params;
    // A check: nothing kept, nothing read back and nothing started.
    if (config.check_only) return {};
    sent = load("sent.json", {});
    loadCursor();
    stopped = false;
    schedule(pollGen);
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

  // What came in since `since` (milliseconds since 1970): pill.dev asks at
  // start, after a restart and every ten minutes. Answer every message since
  // then, as notifications are not: ones the poller already passed on too.
  // pill.dev drops a repeat by its id, and one it had not yet written down
  // (held a moment to gather a burst) when it stopped comes back this way.
  // So this neither checks nor marks `seen`, and keeps no cursor.
  async backfill({ since }) {
    if (config?.check_only) throw new Failure(1005, "configured only to check the keys: nothing is backfilled");
    // Your provider: ask for the messages since `since`, e.g.
    //
    //   const answer = await fetch(`${config.settings.base_url}/events?since=${encodeURIComponent(since)}`, {
    //     headers: { authorization: `Bearer ${config.secrets.token}` },
    //   });
    //   if (!answer.ok) throw new Failure(1004, `the provider answered ${answer.status}`);
    //   const { events } = await answer.json();
    const events = [];
    const received = events.filter((event) => (event.at ?? 0) >= since).map(formatMessage).filter(Boolean);
    return { received };
  },

  async stop() {
    stopPolling();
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
    write({ jsonrpc: "2.0", id: message.id, error: { code: error?.code ?? 1004, message: String(error?.message ?? error) } });
  }
}, () => process.exit(0));
