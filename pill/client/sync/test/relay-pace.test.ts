// The engine paces everything it sends through a pill.link relay (`pace.ts`), against a model of the Cloudflare
// Durable Objects relay (`pill/vendor/pill-link/docs/protocol.md`, "Relays on Cloudflare Durable Objects"):
// - the device sees no credit: what it sends past the hub's credit waits in the object's memory, at most 1 MiB a
//   stream, and past that the device's whole line is closed (4029);
// - the hub grants 64 KiB of credit back each round trip, as it reads, and answers a message once it has read it all;
// - every frame costs its sealed bytes plus a flat 128. Each message is sealed with the vendored tunnel's own
//   `sealMessage`, so the frames counted are the frames a relay line sends.
// Commands and reads made at once, and commands replayed from the device's outbox on a new line, never pass 1 MiB
// held; one that could never cross the relay is refused before it goes (and dropped from the outbox, so it cannot
// close every line after); the same traffic unpaced on a line the engine takes as direct closes it again and again.
// The hub answers a `ping` with a `pong` as it reads it, in stream order, so a read receipt frees what a slow answer
// (a transcription, a Memory answer) would otherwise hold: nothing waits behind one for minutes.

import { test } from "node:test";
import assert from "node:assert/strict";

import { DICTATION_CHUNK_MOST } from "../src/dictation.js";
import { VERSION } from "../src/frames.js";
import type { Have } from "../src/frames.js";
import type { Disk, First, Waiting } from "../src/disk.js";
import { startLocal } from "../src/local.js";
import type { Pill } from "../src/client.js";
import { RELAY_MESSAGE_MOST, TOO_LARGE_FOR_RELAY } from "../src/pace.js";
import { Sealer, sealMessage } from "../src/pill_link/tunnel.js";
import { until } from "./hub.js";
import { saidOf } from "./said.js";
import { sleep } from "./util.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const DO_STREAM_MOST = 1 * MiB;
const WINDOW = 64 * KiB;
const FRAME_FLAT = 128;
/** A relay as a pairing names it: its address and the hub's Ed25519 key (43 characters of base64url). */
const RELAY = { relayUrl: "https://relay.example.com", hubKey: "A".repeat(43) };
const quick = { waitFirst: 20, waitMost: 100, dialMost: 2_000 };

type Said = { t: string; id?: string; req?: number; n?: number; name?: string; what?: string; args?: Record<string, unknown> };

/**
 * A hub behind the model relay, as the socket the engine dials. `peak`: the most the relay held of a line's stream;
 * `closes`: how many lines it closed with 4029; `got`: every `cmd` and `get` the hub read, in order; `pings`: how many
 * pings it read (answered at once, as the hub does); `transcribeMs`: how long a dictation takes to answer once read;
 * `readMs`: how long a named read (`recall.ask`) takes.
 */
function relayHub(opts: { transcribeMs?: number; readMs?: Record<string, number>; warm?: "got" | "failed" | "silent" } = {}) {
  const hub = {
    peak: 0,
    closes: 0,
    dials: 0,
    pings: 0,
    got: [] as Said[],
    /** Each piece of a streamed recording the hub read: its id, its `seq`, its bytes decoded. */
    streamed: [] as Array<{ id: string; seq: number; bytes: number }>,
    /** The line's socket now, to drop. */
    drop: null as null | (() => void),
  };
  const frame = (body: object) => {
    const json = new TextEncoder().encode(JSON.stringify(body));
    const out = new Uint8Array(json.length + 2);
    out[0] = VERSION;
    out.set(json, 2);
    return out.buffer;
  };
  class Socket {
    binaryType = "arraybuffer";
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    private sealer = new Sealer(new Uint8Array(32).fill(5));
    /** Frames the relay holds for the hub, in order: each its cost, and the message it ends (on its last frame). */
    private held: Array<{ cost: number; ends: Said | null }> = [];
    private heldBytes = 0;
    private ticking = false;
    constructor(public url: string) {
      hub.dials++;
      setTimeout(() => {
        this.readyState = 1;
        hub.drop = () => this.close(1006, "dropped");
        this.onopen?.();
      }, 0);
    }
    send(data: Uint8Array) {
      if (this.readyState !== 1) throw new Error("closed");
      const said = saidOf(data) as unknown as Said;
      if (said.t === "hello") {
        setTimeout(() => this.say({ t: "welcome", member: "m", rev: 0, batch_ms: 10, screenful: 10, warm_most: 1, version: VERSION }), 0);
        return;
      }
      const frames = sealMessage(this.sealer, data);
      frames.forEach((f, i) => {
        const cost = f.length + FRAME_FLAT;
        this.held.push({ cost, ends: i === frames.length - 1 ? said : null });
        this.heldBytes += cost;
      });
      hub.peak = Math.max(hub.peak, this.heldBytes);
      if (this.heldBytes > DO_STREAM_MOST) {
        hub.closes++;
        this.close(4029, "the relay's buffer for the stream is full");
        return;
      }
      if (!this.ticking) {
        this.ticking = true;
        setTimeout(() => this.tick(), 1);
      }
    }
    /** One round trip: a window of credit, spent on whole frames in order; a message read whole is answered. */
    private tick() {
      if (this.readyState !== 1) return;
      let credit = WINDOW;
      while (this.held.length && this.held[0]!.cost <= credit) {
        const f = this.held.shift()!;
        credit -= f.cost;
        this.heldBytes -= f.cost;
        if (f.ends) this.read(f.ends);
      }
      if (this.held.length) setTimeout(() => this.tick(), 1);
      else this.ticking = false;
    }
    private read(said: Said) {
      if (said.t === "ping") {
        hub.pings++;
        return void this.say({ t: "pong", n: said.n });
      }
      if (said.t !== "cmd" && said.t !== "get") return;
      hub.got.push(said);
      if (said.t === "cmd") return void setTimeout(() => this.say({ t: "done", id: said.id, rev: 0, output: { n: hub.got.length } }), 0);
      if (said.what === "dictation_transcribe") return void setTimeout(() => this.say({ t: "dictation_result", req: said.req, ok: true, text: "heard" }), opts.transcribeMs ?? 0);
      if (said.what?.startsWith("terminal_")) return void setTimeout(() => this.say({ t: "terminal_ack", req: said.req }), 0);
      if (said.what === "threads") return void setTimeout(() => this.say({ t: "got", req: said.req, rev: 0, rows: [] }), 0);
      if (said.what === "dictation_begin") return void setTimeout(() => this.say({ t: "got", req: said.req, rev: 0, rows: [] }), 0);
      if (said.what === "dictation_chunk") {
        const piece = said as unknown as { id: string; seq: number; pcm_b64: string };
        hub.streamed.push({ id: piece.id, seq: piece.seq, bytes: Buffer.from(piece.pcm_b64, "base64").length });
        return void setTimeout(() => this.say({ t: "got", req: said.req, rev: 0, rows: [] }), 0);
      }
      if (said.what === "dictation_end") {
        const total = hub.streamed.filter((p) => p.id === (said as unknown as { id: string }).id).reduce((a, p) => a + p.bytes, 0);
        return void setTimeout(() => this.say({ t: "dictation_result", req: said.req, ok: true, text: `pcm ${total}` }), opts.transcribeMs ?? 0);
      }
      if (said.what === "dictation_abort") return void setTimeout(() => this.say({ t: "failed", req: said.req, reason: "unknown request" }), 0);
      if (said.what === "dictation_warm") {
        // A hub that knows it answers an empty `got`; an older one, `failed`; a busy one, not yet.
        if (opts.warm === "silent") return;
        if (opts.warm === "failed") return void setTimeout(() => this.say({ t: "failed", req: said.req, reason: "unknown request" }), 0);
        return void setTimeout(() => this.say({ t: "got", req: said.req, rev: 0, rows: [] }), 0);
      }
      setTimeout(() => this.say({ t: "read_got", req: said.req, answer: { read: said.name ?? said.what } }), opts.readMs?.[said.name ?? ""] ?? 0);
    }
    private say(body: object) {
      if (this.readyState === 1) this.onmessage?.({ data: frame(body) });
    }
    close(code = 1000, reason = "") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.held = [];
      this.heldBytes = 0;
      setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
  }
  return { hub, socket: Socket as unknown as typeof WebSocket };
}

/** A device's database holding nothing but the commands `outbox` left waiting, noting what is dropped from it. */
function outboxDisk(outbox: Waiting[]): Disk & { dropped: number[]; put: string[] } {
  const have: Have = { core: 0, open: 0, threads: 0 };
  const first: First = { member: "m", have, tails: {}, rows: [], outbox, deltas: new Map(), slim: [] };
  const dropped: number[] = [];
  const put: string[] = [];
  return {
    dropped,
    put,
    async loadFirst() {
      return first;
    },
    async loadRest() {
      return { rows: [], runs: [] };
    },
    async save() {},
    async putCommand(c: Waiting) {
      put.push(c.id);
    },
    async dropCommand(n: number) {
      dropped.push(n);
    },
    async loadOutbox() {
      return [];
    },
    async replaceOutbox() {},
    async clear() {},
    close() {},
  };
}

/**
 * Base64 of a file or a recording that takes `n` bytes (and a few in a hundred more) on the line: of random bytes (`c` seeds them), which a frame
 * deflates to three quarters of its characters, so a third more characters than that.
 */
function b64(n: number, c = "A"): string {
  const out = Buffer.alloc(n);
  let x = c.charCodeAt(0) * 2_654_435_761;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x >>> 24;
  }
  return out.toString("base64");
}

test("through a relay, uploads, a long dictation, reads and messages made at once never pass 1 MiB held; the messages go ahead of the pieces that wait", async () => {
  const { hub, socket } = relayHub({ transcribeMs: 150 });
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const pieces = [0, 1, 2, 3].map((i) => pill.send("attachment.upload", { upload_id: "ul_1", offset: i * 512 * KiB, done: i === 3, data: b64(700 * KiB, "B") }));
    // A recording near the most one message may carry: it goes alone, and the hub takes a while to answer it.
    const heard = pill.dictate(b64(900 * KiB, "C"), "audio/wav");
    const typed = [0, 1, 2].map((i) => pill.send("thread.send", { thread: "thr_03100000000000000000000000", text: `message ${i}` }));
    const read = pill.read("places.list", {});
    const answers = await Promise.all([...pieces, ...typed].map((s) => s.answer));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers.filter((a) => !a.ok)));
    assert.equal((await heard).text, "heard");
    assert.deepEqual(await read, { read: "places.list" });
    assert.equal(hub.closes, 0, "never closed");
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
    // The pieces reach the hub in the order made, and so do the messages, which wait for none but the first.
    const cmds = hub.got.filter((g) => g.t === "cmd").map((g) => (g.name === "thread.send" ? String(g.args?.text) : `piece ${Number(g.args?.offset) / (512 * KiB)}`));
    assert.deepEqual(cmds, ["piece 0", "message 0", "message 1", "message 2", "piece 1", "piece 2", "piece 3"]);
    assert.ok(hub.got.findIndex((g) => g.name === "places.list") < hub.got.findIndex((g) => g.args?.offset === 512 * KiB), "nor does the read");
    const relay = (engine.stats() as unknown as { relay: { on: boolean; inFlight: number; waiting: number } }).relay;
    assert.deepEqual(relay, { on: true, inFlight: 0, waiting: 0 });
  } finally {
    await close();
  }
});

test("a recording says where it was spoken from, and nothing when it is not given", async () => {
  const { hub, socket } = relayHub();
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    assert.equal((await pill.dictate("AA==", "audio/wav", { project: "prj_03100000000000000000000000", thread: "thr_03100000000000000000000000" })).text, "heard");
    assert.equal((await pill.dictate("AA==", "audio/wav", { project: "prj_03100000000000000000000000" })).text, "heard");
    assert.equal((await pill.dictate("AA==", "audio/wav")).text, "heard");
    const asked = hub.got.filter((g) => g.what === "dictation_transcribe") as unknown as Record<string, unknown>[];
    assert.deepEqual(
      asked.map((g) => [g.project, g.thread]),
      [["prj_03100000000000000000000000", "thr_03100000000000000000000000"], ["prj_03100000000000000000000000", undefined], [undefined, undefined]],
    );
    assert.ok(!("project" in asked[2]!) && !("thread" in asked[2]!), "left out, not sent empty");
  } finally {
    await close();
  }
});

test("a mic press warms the hub once, says where it is spoken from, and an older hub's refusal is passed over", async () => {
  for (const warm of ["got", "failed"] as const) {
    const { hub, socket } = relayHub({ warm });
    const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
    try {
      await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
      // Never rejects, whatever the hub says.
      assert.equal(await pill.dictationWarm({ project: "prj_03100000000000000000000000", thread: "thr_03100000000000000000000000" }), undefined, warm);
      // Pressed again at once for the same place: one warm is enough.
      assert.equal(await pill.dictationWarm({ project: "prj_03100000000000000000000000", thread: "thr_03100000000000000000000000" }), undefined, warm);
      // Elsewhere: warmed again, and nothing is sent empty.
      assert.equal(await pill.dictationWarm(), undefined, warm);
      const asked = hub.got.filter((g) => g.what === "dictation_warm") as unknown as Record<string, unknown>[];
      assert.deepEqual(
        asked.map((g) => [g.project, g.thread]),
        [["prj_03100000000000000000000000", "thr_03100000000000000000000000"], [undefined, undefined]],
        warm,
      );
      assert.ok(!("project" in asked[1]!) && !("thread" in asked[1]!), "left out, not sent empty");
      // A dictation after it goes as ever.
      assert.equal((await pill.dictate("AA==", "audio/wav", { project: "prj_03100000000000000000000000", thread: "thr_03100000000000000000000000" })).text, "heard", warm);
    } finally {
      await close();
    }
  }
});

test("25 seconds streamed while the member speaks cross the relay a piece at a time, and a message typed meanwhile is not held up", async () => {
  const { hub, socket } = relayHub();
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const id = "6a1f0c2e-4b7d-4e59-9a0c-3d2b1e8f7a65";
    await pill.dictationBegin(id, { project: "prj_03100000000000000000000000", thread: "thr_03100000000000000000000000" });
    const begun = hub.got.find((g) => g.what === "dictation_begin") as unknown as Record<string, unknown>;
    assert.deepEqual([begun.id, begun.rate, begun.project, begun.thread, "skip_cleanup" in begun], [id, 16000, "prj_03100000000000000000000000", "thr_03100000000000000000000000", false]);
    // Half a second a piece (16,000 bytes of PCM), each answered before the next goes; a message typed halfway.
    const piece = new Uint8Array(16_000).fill(7);
    let typed: Promise<unknown> | null = null;
    for (let seq = 0; seq < 50; seq++) {
      if (seq === 25) typed = pill.send("thread.rename", { thread: "thr_03100000000000000000000000", title: "Typed while speaking" }).answer;
      await pill.dictationChunk(id, seq, Buffer.from(piece).toString("base64"));
    }
    const heard = await pill.dictationEnd(id);
    assert.equal(heard.text, `pcm ${50 * 16_000}`, "every piece, in turn");
    assert.deepEqual(hub.streamed.map((p) => p.seq), Array.from({ length: 50 }, (_, i) => i));
    assert.ok(50 * 16_000 > 768 * KiB * 0.75, "past what one message carries whole through the relay");
    await typed;
    assert.ok(hub.peak < DO_STREAM_MOST && hub.closes === 0, `the relay held ${hub.peak} bytes and closed ${hub.closes} lines`);
    assert.ok(!("mime_type" in begun) && !("filename" in begun), "PCM, as an older hub reads it");
    // One that goes as it was recorded says its type and name; in pieces of the most one carries, it is never too large
    // for the relay, however long.
    const recorded = "7b2a1d3f-0000-4e59-9a0c-3d2b1e8f7a65";
    await pill.dictationBegin(recorded, { mimeType: "audio/mp4", filename: "speech.mp4" });
    const said = hub.got.filter((g) => g.what === "dictation_begin").at(-1) as unknown as Record<string, unknown>;
    assert.deepEqual([said.id, said.mime_type, said.filename], [recorded, "audio/mp4", "speech.mp4"]);
    for (let seq = 0; seq < 12; seq++) await pill.dictationChunk(recorded, seq, Buffer.alloc(DICTATION_CHUNK_MOST, seq).toString("base64"));
    assert.equal((await pill.dictationEnd(recorded)).text, `pcm ${12 * DICTATION_CHUNK_MOST}`);
    assert.ok(hub.peak < DO_STREAM_MOST && hub.closes === 0, `the relay held ${hub.peak} bytes and closed ${hub.closes} lines`);
    // Calling one off never rejects, whatever the hub says.
    assert.equal(await pill.dictationAbort(id), undefined);
  } finally {
    await close();
  }
});

test("a warm the hub never answers holds up no dictation", async () => {
  const { socket } = relayHub({ warm: "silent" });
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    let settled = false;
    void pill.dictationWarm({ thread: "thr_03100000000000000000000000" }).then(() => (settled = true));
    assert.equal((await pill.dictate("AA==", "audio/wav", { thread: "thr_03100000000000000000000000" })).text, "heard");
    assert.equal(settled, false, "the warm is still unanswered, and nothing waited on it");
  } finally {
    await close();
  }
});

test("a message typed while a long transcription waits for its answer is not held up behind it", async () => {
  const { hub, socket } = relayHub({ transcribeMs: 1_500 });
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const heard = pill.dictate(b64(900 * KiB), "audio/wav");
    await until(() => hub.got.some((g) => g.what === "dictation_transcribe"), 5_000, "the recording read");
    const t0 = Date.now();
    assert.ok((await pill.send("thread.send", { thread: "thr_03100000000000000000000000", text: "quick" }).answer).ok);
    assert.ok(Date.now() - t0 < 1_000, `answered in ${Date.now() - t0} ms, behind the transcription`);
    assert.equal((await heard).text, "heard");
    assert.equal(hub.closes, 0);
  } finally {
    await close();
  }
});

test("through a relay, what is typed after a long paste is written after it, all of it: by an upload, and as the paste's own last piece", async () => {
  const [node, terminalId, viewerId] = ["nod_03100000000000000000000000", "pty-1", "v-1"];
  /** Bytes with nothing to gain by deflating. */
  const random = (n: number) => Buffer.from(b64(n, "P"), "base64");
  type Typed = Said & { terminal_id?: string; seq?: number; data_b64?: string };
  /** What the terminal wrote of what the hub read, as its PTY does: a piece numbered no higher than the last is dropped, and nobody told. */
  const written = (got: Said[]) => {
    let applied = 0;
    const out: Buffer[] = [];
    for (const g of got as Typed[]) {
      if (g.what !== "terminal_input" || g.seq! <= applied) continue;
      applied = g.seq!;
      out.push(Buffer.from(g.data_b64!, "base64"));
    }
    return Buffer.concat(out);
  };
  const paced = async (go: (pill: Pill) => Array<Promise<unknown>>) => {
    const { hub, socket } = relayHub();
    const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
    try {
      await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
      await Promise.all(go(pill));
      assert.equal(hub.closes, 0);
      assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
      return hub.got;
    } finally {
      await close();
    }
  };
  /** Text typed or pasted, in the pieces the app makes of it (48 KiB each). */
  const type = (pill: Pill, bytes: Buffer, from: number) => {
    const out: Array<Promise<unknown>> = [];
    for (let at = 0; at < bytes.length; at += 48 * KiB) out.push(pill.terminalInput({ node, terminalId, viewerId, seq: from + out.length, dataB64: bytes.subarray(at, at + 48 * KiB).toString("base64") }));
    return out;
  };

  // Beside an upload: 20 KB pasted, Enter, then the terminal resized, let go of and closed.
  const paste = random(20_000);
  const got = await paced((pill) => [
    ...[0, 1].map((i) => pill.send("attachment.upload", { upload_id: "ul_1", offset: i, done: i === 1, data: b64(600 * KiB, String(i)) }).answer),
    ...type(pill, paste, 1),
    ...type(pill, Buffer.from("\r"), 2),
    pill.terminalResize({ node, terminalId, cols: 100, rows: 30 }),
    pill.terminalUnsubscribe({ node, terminalId }),
    pill.terminalClose({ node, terminalId }),
  ]);
  assert.deepEqual(got.filter((g) => g.what?.startsWith("terminal_")).map((g) => g.what), ["terminal_input", "terminal_input", "terminal_resize", "terminal_unsubscribe", "terminal_close"]);
  assert.deepEqual(written(got), Buffer.concat([paste, Buffer.from("\r")]), "the paste, then Enter");

  // Alone, about 1 MB: 22 pieces, the last a small one.
  const large = random(21 * 48 * KiB + 1_000);
  const all = await paced((pill) => type(pill, large, 1));
  assert.deepEqual((all as Typed[]).map((g) => g.seq), Array.from({ length: 22 }, (_, i) => i + 1));
  assert.ok(written(all).equals(large), "every byte");
});

test("an upload's small last piece, and a short message after a long one in the same thread, keep their places through a relay", async () => {
  const { hub, socket } = relayHub();
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const [one, two] = ["thr_03100000000000000000000000", "thr_03100000000000000000000001"];
    const piece = (i: number, done: boolean, n: number) => pill.send("attachment.upload", { upload_id: "ul_9", offset: i, done, data: b64(n, String(i)) });
    const sent = [
      piece(0, false, 600 * KiB),
      piece(1, false, 600 * KiB),
      piece(2, true, 1 * KiB),
      pill.send("thread.send", { thread: one, text: b64(200 * KiB, "L") }),
      pill.send("thread.send", { thread: one, text: "after the long one" }),
      pill.send("thread.rename", { thread: two, title: "elsewhere" }),
    ];
    const answers = await Promise.all(sent.map((s) => s.answer));
    assert.ok(answers.every((a) => a.ok));
    const said = hub.got.map((g) => (g.name === "attachment.upload" ? `piece ${g.args?.offset}` : g.name === "thread.rename" ? "elsewhere" : String(g.args?.text).length > 100 ? "long" : "short"));
    assert.deepEqual(said, ["piece 0", "elsewhere", "piece 1", "piece 2", "long", "short"]);
    assert.equal(hub.closes, 0);
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
  } finally {
    await close();
  }
});

/** `seconds` of 16 kHz mono 16-bit WAV, as the app sends it: base64. */
const wav = (seconds: number) => b64(4 * Math.ceil((44 + seconds * 16_000 * 2) / 3), "W");

test("a 10 s dictation made while an upload runs frees its bytes once read: the upload goes on, and a message typed after is answered within a round trip", async () => {
  const { hub, socket } = relayHub({ transcribeMs: 3_000 });
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    let heardAt = 0;
    // An upload as the app sends one: a 512 KiB piece at a time, each once the one before is answered.
    const piece = b64(4 * Math.ceil((512 * KiB) / 3), "B");
    let pieces = 0;
    const upload = (async () => {
      for (let i = 0; i < 4; i++) {
        const a = await pill.send("attachment.upload", { upload_id: "ul_3", offset: i * 512 * KiB, done: i === 3, data: piece }).answer;
        assert.ok(a.ok, JSON.stringify(a));
        pieces++;
      }
    })();
    // Made while the first piece is on its way: it does not fit beside it, and waits its turn.
    const heard = pill.dictate(wav(10), "audio/wav").then((r) => ((heardAt = Date.now()), r));
    await until(() => hub.got.some((g) => g.what === "dictation_transcribe"), 5_000, "the recording read");
    await until(() => pieces >= 2, 2_000, "the upload going on while the recording is transcribed");
    const t0 = Date.now();
    assert.ok((await pill.send("thread.send", { thread: "thr_03100000000000000000000000", text: "after the recording" }).answer).ok);
    const took = Date.now() - t0;
    assert.ok(took < 1_000, `answered in ${took} ms, behind the transcription`);
    await upload;
    assert.equal(heardAt, 0, "the whole upload went before the transcription was answered");
    assert.equal((await heard).text, "heard");
    assert.ok(hub.pings >= 1, "read receipts went");
    assert.equal(hub.closes, 0, "never closed");
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
    const order = hub.got.filter((g) => g.t === "cmd" || g.what === "dictation_transcribe").map((g) => (g.t === "cmd" ? (g.name === "thread.send" ? "message" : `piece ${Number(g.args?.offset) / (512 * KiB)}`) : "dictation"));
    assert.deepEqual(order.slice(0, 2), ["piece 0", "dictation"], "in the order made");
    assert.deepEqual(order.filter((o) => o.startsWith("piece")), ["piece 0", "piece 1", "piece 2", "piece 3"]);
    await until(() => (engine.stats() as unknown as { relay: { inFlight: number; waiting: number } }).relay.inFlight === 0, 2_000, "nothing held");
  } finally {
    await close();
  }
});

test("a Memory answer that takes its time holds nothing back: a 20 s dictation after it goes once it is read, and a message after that", async () => {
  const { hub, socket } = relayHub({ transcribeMs: 0, readMs: { "recall.ask": 3_000 } });
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    let answeredAt = 0;
    const memory = pill.read("recall.ask", { question: "what changed this week?" }).then((r) => ((answeredAt = Date.now()), r));
    await until(() => hub.got.some((g) => g.name === "recall.ask"), 5_000, "the question read");
    // Over the budget on its own: it goes beside the question, still held until its answer, within the most one may.
    const t0 = Date.now();
    const heard = pill.dictate(wav(20), "audio/wav");
    const typed = pill.send("thread.send", { thread: "thr_03100000000000000000000000", text: "after the recording" });
    assert.equal((await heard).text, "heard");
    assert.ok((await typed.answer).ok);
    const took = Date.now() - t0;
    assert.ok(took < 1_000, `answered in ${took} ms, behind the Memory answer`);
    assert.equal(answeredAt, 0, "the Memory answer is still on its way");
    assert.deepEqual(await memory, { read: "recall.ask" });
    assert.equal(hub.closes, 0, "never closed");
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
    assert.deepEqual(
      hub.got.map((g) => g.name ?? g.what),
      ["recall.ask", "dictation_transcribe", "thread.send"],
      "in the order made",
    );
    await until(() => (engine.stats() as unknown as { relay: { inFlight: number; waiting: number } }).relay.inFlight === 0, 2_000, "nothing held");
  } finally {
    await close();
  }
});

test("the model bites: the same uploads on a line the engine takes as direct close it with 4029, again on every line", async () => {
  const { hub, socket } = relayHub();
  // No relay named: the engine takes the line as direct and paces nothing.
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    for (let i = 0; i < 3; i++) pill.send("attachment.upload", { upload_id: "ul_1", offset: i, done: false, data: b64(700 * KiB) });
    await until(() => hub.closes >= 3, 5_000, "closed on every line, the commands sent again on each");
    assert.ok(hub.peak > DO_STREAM_MOST);
  } finally {
    await close();
  }
});

test("commands replayed from the device on a new line are paced; one too large is refused and dropped; a picture is never sent", async () => {
  const { hub, socket } = relayHub();
  const made = Date.now();
  const outbox: Waiting[] = [
    { n: 1, id: "c1", name: "wiki.write", args: { page: "p1", content: b64(500 * KiB, "1") }, made },
    { n: 2, id: "c2", name: "wiki.write", args: { page: "p2", content: b64(500 * KiB, "2") }, made },
    // Written by an older version: a picture too large for any relay. It would close every line it went on.
    { n: 3, id: "c3", name: "picture.upload", args: { data: b64(1_400 * KiB, "3") }, made },
    // A body no relay can carry in one message.
    { n: 4, id: "c4", name: "wiki.write", args: { page: "p4", content: b64(1_200 * KiB, "4") }, made },
    { n: 5, id: "c5", name: "thread.send", args: { thread: "thr_03100000000000000000000000", text: "after" }, made },
    { n: 6, id: "c6", name: "wiki.write", args: { page: "p6", content: b64(500 * KiB, "6") }, made },
  ];
  const disk = outboxDisk(outbox);
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, disk, locks: null, ...quick });
  try {
    await until(() => hub.got.filter((g) => g.t === "cmd").length >= 4 && pill.status.waiting === 0, 10_000, "the outbox sent");
    await sleep(50);
    assert.deepEqual(
      hub.got.filter((g) => g.t === "cmd").map((g) => g.id),
      ["c1", "c5", "c2", "c6"],
      "pages in the order made, the message past the one that waits; the picture and the body too large never sent",
    );
    assert.equal(hub.closes, 0, "never closed");
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
    assert.ok(disk.dropped.includes(4), "the command too large is dropped from the device");
    assert.equal(engine.stats().waiting, 0);
  } finally {
    await close();
  }
});

test("through a relay, a command or read too large for it is refused at once, said in words, and never sent", async () => {
  const { hub, socket } = relayHub();
  const disk = outboxDisk([]);
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, disk, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const sent = pill.send("wiki.write", { page: "p", content: b64(1_100 * KiB) });
    const a = await sent.answer;
    assert.equal(a.ok, false);
    if (a.ok) return;
    assert.equal(a.rejected.why, "too_large");
    assert.ok(a.reason.toLowerCase().includes(TOO_LARGE_FOR_RELAY), a.reason);
    assert.ok(/about 1\.\d MB/.test(a.reason), a.reason);
    await until(() => disk.dropped.length === 1, 2_000, "dropped from the device");
    await assert.rejects(pill.dictate(b64(1_000 * KiB), "audio/wav"), (e: Error) => e.message.toLowerCase().includes(TOO_LARGE_FOR_RELAY));
    // Under what one message may cost, though more than that before it is deflated: it goes.
    assert.ok(b64(900 * KiB).length > RELAY_MESSAGE_MOST);
    assert.ok((await pill.send("wiki.write", { page: "p", content: b64(900 * KiB) }).answer).ok);
    assert.deepEqual(hub.got.map((g) => g.t), ["cmd"]);
    assert.equal(hub.closes, 0);
  } finally {
    await close();
  }
});

test("a line that drops with commands waiting their turn sends them again on the next, paced, each answered once", async () => {
  const { hub, socket } = relayHub();
  const { pill, engine, close } = await startLocal({ url: "wss://relay.example.com/line", token: "t", socket, relay: RELAY, locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    const sent = [0, 1, 2, 3, 4].map((i) => pill.send("attachment.upload", { upload_id: "ul_2", offset: i, done: false, data: b64(600 * KiB, String(i)) }));
    await until(() => hub.got.length >= 1, 5_000, "the first read");
    hub.drop!();
    const before = hub.got.length;
    const answers = await Promise.all(sent.map((s) => s.answer));
    assert.ok(answers.every((a) => a.ok));
    assert.ok(engine.welcomes >= 2, "a second line");
    assert.equal(hub.closes, 0);
    assert.ok(hub.peak <= RELAY_MESSAGE_MOST, `held at most ${hub.peak}`);
    // Every one reached the hub, in order on each line (one sent before the drop may come again).
    const offsets = hub.got.map((g) => Number(g.args?.offset));
    for (const i of [0, 1, 2, 3, 4]) assert.ok(offsets.includes(i), `${i} arrived: ${offsets}`);
    const again = offsets.slice(before);
    assert.ok(again.length > 0, "sent again on the second line");
    assert.deepEqual(again, [...again].sort((x, y) => x - y), "in order on the second line");
    await until(() => (engine.stats() as unknown as { relay: { inFlight: number } }).relay.inFlight === 0, 2_000, "nothing held");
  } finally {
    await close();
  }
});
