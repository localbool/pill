// A proxy that takes a CONNECT and then says nothing. In a file of its own, since it waits out a real dial (15 s):
// `node --test` runs files side by side.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { describe, test } from "node:test";

import { FakeHub, hubIdOf, load } from "./hub.mjs";

describe("a proxy that stalls", { concurrency: true }, () => {
  for (const answers of [true, false]) {
    test(`the program ends once its dial is given up, though the proxy ${answers ? "said 200 and then nothing" : "never answered"}`, async (t) => {
      const hub = await FakeHub.start();
      t.after(() => hub.stop());
      await hubIdOf(hub, (await load("../client/sync/src/pill_link/tunnel.ts")).hubIdFromKey);
      const open = new Set();
      const proxy = createServer();
      proxy.on("connect", (_req, socket) => {
        open.add(socket);
        socket.on("error", () => {});
        // Read, so that its end is seen; an HTTP server's socket is not closed by that alone.
        socket.resume();
        socket.on("end", () => socket.destroy());
        socket.on("close", () => open.delete(socket));
        if (answers) socket.write("HTTP/1.1 200 OK\r\n\r\n");
      });
      await new Promise((done) => proxy.listen(0, "127.0.0.1", done));
      t.after(() => { for (const socket of open) socket.destroy(); proxy.close(); });
      const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}` };

      // Closed by whoever dialled, as `mcp` and `watch` go on after: nothing of it is left open.
      const { NodeSocket } = await load("src/socket.ts");
      const saved = process.env.HTTPS_PROXY;
      process.env.HTTPS_PROXY = env.HTTPS_PROXY;
      const ws = new NodeSocket("wss://pill.example.com/");
      if (saved === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = saved;
      while (!open.size) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 100));
      ws.close();
      for (let i = 0; i < 100 && open.size; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(open.size, 0, "the socket to the proxy is closed");

      // The whole program: said once the dial is given up, and gone with it.
      const from = Date.now();
      const got = await hub.run(["pair", "-"], { input: hub.relayLink(randomBytes(8).toString("hex")).replace(hub.base, "https://pill.example.com"), env });
      assert.equal(got.code, 4, got.stderr);
      assert.ok(Date.now() - from < 30_000, `it took ${Date.now() - from} ms`);
    });
  }
});
