#!/usr/bin/env node
// The suite's in-sandbox probe, for a sandbox with node and no python3: the
// same as probe-server.py (GET /healthz and /_pill/healthz, /ws echo).
// Usage: probe-server.mjs <port> <marker> [<host>] (127.0.0.1, or 0.0.0.0)
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const marker = process.argv[3] ?? "probe";
const host = process.argv[4] === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
const server = createServer((req, res) => {
  if (req.url.startsWith("/healthz") || req.url.startsWith("/_pill/healthz")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`ok ${marker}\n`);
  } else {
    res.writeHead(404);
    res.end("not here\n");
  }
});
server.on("upgrade", (req, sock) => {
  const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buf = Buffer.alloc(0);
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f;
      let n = buf[1] & 0x7f;
      let at = 2;
      if (n === 126) {
        if (buf.length < 4) return;
        n = buf.readUInt16BE(2);
        at = 4;
      } else if (n === 127) {
        if (buf.length < 10) return;
        n = Number(buf.readBigUInt64BE(2));
        at = 10;
      }
      const masked = buf[1] & 0x80;
      const need = at + (masked ? 4 : 0) + n;
      if (buf.length < need) return;
      const mask = masked ? buf.subarray(at, at + 4) : Buffer.alloc(4);
      const data = Buffer.from(buf.subarray(at + (masked ? 4 : 0), need));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      buf = buf.subarray(need);
      if (op === 8) {
        sock.end(Buffer.from([0x88, 0]));
        return;
      }
      const len = data.length;
      const head = len < 126 ? Buffer.from([0x80 | (op === 9 ? 10 : op), len]) : len < 65536 ? Buffer.from([0x80 | op, 126, len >> 8, len & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
      sock.write(Buffer.concat([head, data]));
    }
  });
  sock.on("error", () => {});
});
server.listen(port, host, () => console.log(`listening ${host}:${port}`));
