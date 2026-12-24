// A files ask from the page reaches the hub as a `get` with the node it names: a folder at a node's home, and a
// thread's file on the node the thread ran on. Nothing named, nothing sent.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { ClientFrame } from "../src/frames.js";
import { StandIn, until } from "./hub.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

test("a files ask carries its node to the hub's get frame", async () => {
  const hub = await StandIn.start();
  try {
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await until(() => pill.status.caughtUp, 10_000, "the first catch-up");
      const sent: ClientFrame[] = [];
      const send = engine.line.send.bind(engine.line);
      engine.line.send = (frame) => {
        if (frame.t === "get" && (frame.what === "folder" || frame.what === "file")) sent.push(frame);
        return send(frame);
      };
      // Whatever the stand-in answers, the frame is what is checked.
      const settle = (p: Promise<unknown>) => Promise.race([p.catch(() => null), new Promise((r) => setTimeout(r, 2_000))]);
      await settle(pill.files({ what: "folder", node: "nod_01M9AAAAAAAAAAAAAAAAAAAAAA", path: "~" }));
      await settle(pill.files({ what: "file", node: "nod_01M9BBBBBBBBBBBBBBBBBBBBBB", thread: "thr_01M9CCCCCCCCCCCCCCCCCCCCCC", path: "out/a.png", offset: 0, length: 1024 }));
      await settle(pill.files({ what: "folder", path: "/srv" }));
      await until(() => sent.length === 3, 5_000, "three asks sent");
      const [folder, file, none] = sent as Array<Record<string, unknown>>;
      assert.equal(folder!.node, "nod_01M9AAAAAAAAAAAAAAAAAAAAAA");
      assert.equal(folder!.path, "~");
      assert.equal(file!.node, "nod_01M9BBBBBBBBBBBBBBBBBBBBBB");
      assert.equal(file!.thread, "thr_01M9CCCCCCCCCCCCCCCCCCCCCC");
      assert.equal("node" in none!, false);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
