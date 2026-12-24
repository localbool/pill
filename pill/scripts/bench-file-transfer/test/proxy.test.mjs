import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";

import { Scheduler, oneWayMs, splitHostPort } from "../lib/proxy.mjs";
import { PROFILES, Proxy } from "../lib/proxyctl.mjs";

test("one-way delay is half the RTT, jittered within ± half the jitter, never negative", () => {
  assert.equal(oneWayMs({ rttMs: 160, jitterMs: 20 }, 0.5), 80);
  assert.equal(oneWayMs({ rttMs: 160, jitterMs: 20 }, 0), 70);
  assert.equal(oneWayMs({ rttMs: 160, jitterMs: 20 }, 0.999999) < 90, true);
  assert.equal(oneWayMs({ rttMs: 1, jitterMs: 10 }, 0), 0);
  assert.equal(oneWayMs({}, 0.3), 0);
});

test("delivery keeps the order bytes were read in, and a rate adds serialisation time", () => {
  const s = new Scheduler();
  assert.equal(s.next(0, 80), 80);
  // Read later with less delay: still after the one before.
  assert.equal(s.next(1, 70), 80);
  assert.equal(s.next(20, 80), 100);
  const r = new Scheduler();
  // 1 Mbps: 125,000 bytes take 1,000 ms to serialise.
  assert.equal(r.next(0, 10, 125_000, 1), 1010);
  assert.equal(r.next(0, 10, 125_000, 1), 2010);
});

test("host:port targets", () => {
  assert.deepEqual(splitHostPort("127.0.0.1:4100"), ["127.0.0.1", 4100]);
  assert.deepEqual(splitHostPort("[::1]:80"), ["::1", 80]);
  assert.throws(() => splitHostPort("nohost"));
});

test("the profiles the spec locks", () => {
  assert.deepEqual(PROFILES.lan, { rttMs: 1, jitterMs: 0.2 });
  assert.deepEqual(PROFILES["tailscale-local"], { rttMs: 5, jitterMs: 1 });
  assert.deepEqual(PROFILES["tailscale-wan"], { rttMs: 25, jitterMs: 3 });
  assert.deepEqual(PROFILES["pill-link-eu"], { rttMs: 30, jitterMs: 5 });
  assert.deepEqual(PROFILES["pill-link-dubai"], { rttMs: 160, jitterMs: 20 });
});

test("the proxy process adds its RTT to a ping-pong, carries bytes intact and counts them each way", async () => {
  const echo = net.createServer((s) => {
    s.on("error", () => {});
    s.pipe(s);
  });
  await new Promise((r) => echo.listen(0, "127.0.0.1", r));
  const proxy = await Proxy.start();
  try {
    const port = await proxy.listen("t", `127.0.0.1:${echo.address().port}`);
    const rtt = async () => {
      const sock = net.connect(port, "127.0.0.1");
      sock.on("error", () => {});
      await new Promise((r) => sock.once("connect", r));
      const times = [];
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        sock.write(Buffer.from([k]));
        await new Promise((r) => sock.once("data", r));
        times.push(performance.now() - t0);
      }
      sock.destroy();
      return times.sort((a, b) => a - b)[2];
    };
    await proxy.profile("t", { rttMs: 0, jitterMs: 0 });
    const base = await rtt();
    await proxy.profile("t", { rttMs: 60, jitterMs: 0 });
    const slow = await rtt();
    assert.ok(slow >= 58 && slow < 60 + base + 40, `rtt ${slow} ms (base ${base})`);
    await proxy.stats("t", true);
    // 2 MiB through and back, in order.
    const sock = net.connect(port, "127.0.0.1");
    sock.on("error", () => {});
    const sent = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < sent.length; i++) sent[i] = (i * 31 + 7) & 0xff;
    const back = [];
    let n = 0;
    const done = new Promise((r) =>
      sock.on("data", (d) => {
        back.push(d);
        n += d.length;
        if (n >= sent.length) r();
      }),
    );
    sock.write(sent);
    await done;
    sock.destroy();
    assert.ok(Buffer.concat(back).equals(sent));
    const s = await proxy.stats("t");
    assert.equal(s.up, sent.length);
    assert.equal(s.down, sent.length);
  } finally {
    await proxy.stop();
    echo.close();
  }
});
