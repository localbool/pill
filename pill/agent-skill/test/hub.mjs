// A hub made up for the tests: the feed's frames over a real socket, both straight (`/`) and behind a relay's
// `/v1/tunnel/<hub_id>`, where it does the hub's side of the PLK2 handshake as the spec has it
// (`pill/vendor/pill-link/docs/protocol.md`). The real hub and relay are in real-hub.test.mjs.

import { execFile, spawn } from "node:child_process";
import { createHash, webcrypto as crypto } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
export const AGENT = join(here, "../pill-agent.mjs");
const text = new TextEncoder();
const u32 = (n) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
};
const sha256 = async (...parts) => new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.concat(parts)));
async function hkdf(ikm, salt, info, bytes) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: text.encode(info) }, key, bytes * 8));
}
const V2 = Buffer.from("PLK2");

/** The hub's end of a WebSocket: whole messages in, unmasked frames out. */
class Peer {
  onmessage = () => {};
  onclose = () => {};
  held = Buffer.alloc(0);
  constructor(socket) {
    this.socket = socket;
    socket.on("data", (chunk) => {
      this.held = Buffer.concat([this.held, chunk]);
      while (this.next());
    });
    socket.on("error", () => {});
    socket.on("close", () => this.onclose());
  }
  next() {
    const b = this.held;
    if (b.length < 2) return false;
    let size = b[1] & 0x7f;
    let at = 2;
    if (size === 126) [size, at] = [b.length >= 4 ? b.readUInt16BE(2) : Infinity, 4];
    else if (size === 127) [size, at] = [b.length >= 10 ? Number(b.readBigUInt64BE(2)) : Infinity, 10];
    if (b.length < at + 4 + size) return false;
    if (!(b[1] & 0x80)) throw new Error("a client's frame is masked");
    const mask = b.subarray(at, at + 4);
    const data = Buffer.from(b.subarray(at + 4, at + 4 + size));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    this.held = b.subarray(at + 4 + size);
    const op = b[0] & 15;
    if (op === 2) this.onmessage(data);
    if (op === 8) this.socket.end();
    return true;
  }
  frame(op, data, fin = true) {
    const head = data.length < 126 ? Buffer.from([op, data.length]) : data.length < 65536 ? Buffer.from([op, 126, 0, 0]) : Buffer.from([op, 127, 0, 0, 0, 0, 0, 0, 0, 0]);
    if (head.length === 4) head.writeUInt16BE(data.length, 2);
    if (head.length === 10) head.writeBigUInt64BE(BigInt(data.length), 2);
    if (fin) head[0] |= 0x80;
    if (this.socket.writable) this.socket.write(Buffer.concat([head, data]));
  }
  /** In two frames when it can be, so a client that reads only whole ones fails here. */
  send(data) {
    if (data.length < 2) return this.frame(2, data);
    this.frame(2, data.subarray(0, 1), false);
    this.frame(9, Buffer.from("hi"));
    this.frame(0, data.subarray(1));
  }
  close(code, reason = "") {
    this.frame(8, Buffer.concat([Buffer.from([code >> 8, code & 255]), Buffer.from(reason)]));
    this.socket.end();
  }
}

/**
 * `answers`: what each read, `get` or command answers, by its name; a function is given the arguments. One that
 * throws refuses. `sign`: alters the signature of a handshake's reply.
 */
export class FakeHub {
  approve = () => true;
  sign = (signature) => signature;
  fragment = 256 * 1024;
  tokens = new Set();
  /** Every frame that came, once opened. */
  heard = [];
  lines = new Set();
  hellos = 0;
  proxied = [];
  answers = {};

  static async start(answers = {}) {
    const hub = new FakeHub();
    hub.answers = answers;
    hub.pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    hub.pub = new Uint8Array(await crypto.subtle.exportKey("raw", hub.pair.publicKey));
    hub.e2eKey = Buffer.from(hub.pub).toString("base64url");
    hub.hubKey = "hpk_0123456789abcdef0123";
    hub.server = createServer((_req, res) => res.writeHead(404).end());
    hub.server.on("upgrade", (req, socket) => {
      const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      const peer = new Peer(socket);
      if (req.url === "/") hub.feed(hub.hubKey, (m) => peer.send(m), (code, reason) => peer.close(code, reason), peer);
      else if (req.url === `/v1/tunnel/${hub.hubId}`) hub.tunnel(peer);
      else peer.close(4004, "the hub is not connected");
    });
    // A proxy too, for the tests that go through one.
    hub.server.on("connect", async (req, socket) => {
      hub.proxied.push(req.url);
      const { connect } = await import("node:net");
      const on = connect(hub.port, "127.0.0.1", () => socket.write("HTTP/1.1 200 OK\r\n\r\n"));
      socket.pipe(on).pipe(socket);
      for (const s of [socket, on]) s.on("error", () => {});
    });
    await new Promise((done) => hub.server.listen(0, "127.0.0.1", done));
    hub.port = hub.server.address().port;
    hub.base = `http://127.0.0.1:${hub.port}`;
    hub.dir = mkdtempSync(join(tmpdir(), "pill-agent-test-"));
    hub.home = join(hub.dir, "home");
    return hub;
  }

  async stop() {
    this.server.closeAllConnections();
    for (const line of this.lines) line.peer.socket.destroy();
    this.server.close();
    rmSync(this.dir, { recursive: true, force: true });
  }

  directLink = (token = "pea_direct") => `${this.base}/#k=${this.hubKey}&t=${token}`;
  relayLink = (token = "pea_relay") => `${this.base}/pair/${this.hubId}#k=${this.e2eKey}&t=${token}`;

  /** The hub's side of the handshake, then the feed inside the seal. */
  tunnel(peer) {
    let session = null;
    let turn = Promise.resolve();
    peer.onmessage = (message) => {
      turn = turn.then(async () => {
        if (session) return session.take(message);
        this.hellos++;
        if (message.length !== 41 || !V2.equals(message.subarray(0, 4))) return peer.close(4000, "handshake failed");
        const client = message.subarray(5, 37);
        const eph = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
        const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
        const fragment = Math.min(message.readUInt32BE(37), this.fragment);
        const th = await sha256(text.encode("pill-link/v2/e2e-transcript"), this.pub, message, ephPub, u32(fragment));
        const signature = this.sign(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, this.pair.privateKey, Buffer.concat([text.encode("pill-link/v2/e2e-signature"), th]))));
        const shared = await crypto.subtle.deriveBits({ name: "X25519", public: await crypto.subtle.importKey("raw", client, { name: "X25519" }, false, []) }, eph.privateKey, 256);
        const aes = async (way, use) => crypto.subtle.importKey("raw", await hkdf(shared, th, `pill-link/v2 ${way}`, 32), { name: "AES-GCM" }, false, [use]);
        const opening = await aes("c2h", "decrypt");
        const sealing = await aes("h2c", "encrypt");
        const params = (n) => {
          const iv = Buffer.alloc(12);
          iv.writeBigUInt64BE(BigInt(n), 4);
          return { name: "AES-GCM", iv, additionalData: V2, tagLength: 128 };
        };
        let sent = 0;
        let got = 0;
        let out = Promise.resolve();
        const seal = (kind, data) => {
          const n = sent++;
          out = out.then(async () => peer.send(Buffer.from(await crypto.subtle.encrypt(params(n), sealing, Buffer.concat([Buffer.from([kind]), data])))));
        };
        const line = this.feed(
          this.e2eKey,
          (m) => {
            for (let at = 0; at < m.length; at += fragment) seal(at + fragment >= m.length ? 0 : 1, m.subarray(at, at + fragment));
          },
          (code, reason) => {
            seal(2, Buffer.from(code === 1000 ? reason : `${code} ${reason}`));
            out = out.then(() => peer.close(1000));
          },
          peer,
          false,
        );
        let parts = [];
        session = {
          take: async (sealed) => {
            const plain = Buffer.from(await crypto.subtle.decrypt(params(got++), opening, sealed));
            if (plain[0] === 2) return;
            parts.push(plain.subarray(1));
            if (plain[0] === 1) return;
            const whole = Buffer.concat(parts);
            parts = [];
            line.take(whole);
          },
        };
        peer.send(Buffer.concat([V2, Buffer.from([2]), ephPub, u32(fragment), signature]));
      });
      turn.catch(() => peer.socket.destroy());
    };
  }

  /** One line of the feed, over whatever carries it. */
  feed(hubKey, sendBytes, close, peer, own = true) {
    const line = {
      peer,
      token: null,
      close,
      send: (frame, bytes) => {
        const json = Buffer.from(JSON.stringify(frame));
        if (bytes) return sendBytes(Buffer.concat([Buffer.from([1, 2]), u32(json.length), json, bytes]));
        // As the hub does: a long one is deflated.
        sendBytes(json.length > 512 ? Buffer.concat([Buffer.from([1, 1]), deflateRawSync(json)]) : Buffer.concat([Buffer.from([1, 0]), json]));
      },
      take: (message) => void this.take(line, hubKey, message),
    };
    this.lines.add(line);
    peer.onclose = () => this.lines.delete(line);
    if (own) peer.onmessage = line.take;
    return line;
  }

  async take(line, hubKey, message) {
    const binary = message[1] === 2;
    const cut = binary ? 6 + message.readUInt32BE(2) : message.length;
    const frame = JSON.parse(message.subarray(binary ? 6 : 2, cut).toString());
    const bytes = binary ? message.subarray(cut) : null;
    this.heard.push(bytes ? { ...frame, bytes } : frame);
    const bye = (why, reason, code) => {
      line.send({ t: "bye", why, reason });
      line.close(code, reason);
    };
    if (frame.t === "pair") {
      if (frame.token.includes("spent")) return bye("token", "this pairing link has expired or was used", 4001);
      line.send({ t: "pair_waiting", request: "prq_1", expires_at: Date.now() + 60_000 });
      // In the hub's own words (`crates/hub/src/clients.rs`).
      const said = await this.approve(frame);
      if (said === "late") return bye("token", "nobody approved this screen in time: scan a new link", 4001);
      if (!said) return bye("token", "this screen was denied: ask for a new link", 4001);
      const token = `pat_${this.tokens.size}_secret`;
      this.tokens.add(token);
      line.send({ t: "paired", device: "dev_1", member: "mem_1", token, hub_key: hubKey });
      return line.close(1000, "paired");
    }
    if (frame.t === "hello") {
      if (!this.tokens.has(frame.token)) return bye("token", "that token is no paired device's", 4001);
      line.token = frame.token;
      line.send({ t: "welcome", member: "mem_1", rev: 41, features: this.features ?? ["binary_bytes", "pipelined_upload"], hub_key: this.hubKey, app_version: "1.2.3" });
      line.send({ t: "rows", from: 0, to: 41, changes: [] });
      return line.send({ t: "caught_up", rev: 41 });
    }
    if (frame.t === "ping") return line.send({ t: "pong", n: frame.n });
    if (frame.t === "cmd" || frame.t === "get" || frame.t === "page") {
      const name = frame.t === "cmd" ? frame.name : frame.t === "page" ? "page" : frame.what === "read" ? (frame.name === "record.rows" ? `rows:${frame.args.collection}` : frame.name) : `get:${frame.what}`;
      const answer = this.answers[name];
      try {
        if (answer === undefined) throw new Error(`${name} is not one of them`);
        const got = typeof answer === "function" ? await answer(frame.args ?? frame, { line, frame, bytes }) : answer;
        if (got === undefined) return;
        if (frame.t === "cmd") return line.send({ t: "done", id: frame.id, rev: 42, output: got });
        if (frame.t === "page" || frame.what !== "read") return line.send({ ...got, req: frame.req });
        const { bytes: after, ...rest } = got;
        return after ? line.send({ t: "read_got", req: frame.req, answer: rest }, after) : line.send({ t: "read_got", req: frame.req, answer: got });
      } catch (e) {
        if (frame.t === "cmd") return line.send({ t: "refused", id: frame.id, reason: e.message, rejected: { why: "invalid" } });
        return line.send({ t: "failed", req: frame.req, reason: e.message });
      }
    }
  }

  /** Takes every device's access away, as Disconnect does: its open lines too. */
  revoke() {
    this.tokens.clear();
    for (const line of this.lines) {
      if (!line.token) continue;
      line.send({ t: "bye", why: "token", reason: "this device was removed" });
      line.close(4001, "this device was removed");
    }
  }

  env(extra = {}) {
    const env = { ...process.env };
    for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy", "NODE_OPTIONS"]) delete env[name];
    return { ...env, PILL_AGENT_HOME: this.home, ...extra };
  }

  /** Runs the built `pill-agent.mjs` as an agent does: its exit code, what it said, and its answer read. */
  run(args, { input, env, node = [] } = {}) {
    return new Promise((done) => {
      const child = execFile(process.execPath, [...node, AGENT, ...args], { env: this.env(env), maxBuffer: 64 << 20 }, (error, stdout, stderr) => {
        let answer;
        try {
          answer = JSON.parse(stdout.slice(Math.max(0, stdout.search(/^[[{]/m))));
        } catch {
          // Not JSON: a test that wants it says so.
        }
        done({ code: error ? error.code : 0, stdout, stderr, answer });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });
  }

  spawn(args, env) {
    return spawn(process.execPath, [AGENT, ...args], { env: this.env(env), stdio: ["pipe", "pipe", "pipe"] });
  }
}

/** The hub's id as links and the relay have it: the start of its key's digest, in base32. */
export async function hubIdOf(hub, hubIdFromKey) {
  hub.hubId = await hubIdFromKey(hub.e2eKey);
  return hub.hubId;
}

/** One of `src/`'s modules, or the app's, built on its own and loaded. */
export async function load(path) {
  const { build } = await import("esbuild");
  const out = await build({ entryPoints: [join(here, "..", path)], bundle: true, write: false, format: "esm", platform: "node", target: "node20", loader: { ".md": "text" }, define: { AGENT_VERSION: '"0.0.0-test"' } });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
}
