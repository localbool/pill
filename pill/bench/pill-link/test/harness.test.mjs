// The parts of the harness that decide a number: the distance the proxy adds, percentiles, and the comparison.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

import { openLoop } from "../lib/open-loop.mjs";
import { Link } from "../lib/proxy.mjs";
import { combine, compare, markdown, metric, pool } from "../lib/report.mjs";
import { resultBase, vendored } from "../lib/run.mjs";
import { mbps, summary } from "../lib/stats.mjs";
import { plainBytes, upRatio } from "../lib/up.mjs";

test("a link delays every chunk by its one-way delay, in order, after the connection is up", () => {
  const link = new Link({ delayMs: 40, opensAt: 1160 });
  assert.equal(link.due(1000, 10), 1200, "the first waits for the TCP and TLS handshakes");
  assert.equal(link.due(1010, 10), 1200);
  assert.equal(link.due(2000, 10), 2040);
});

test("a link at a rate sends one chunk after another", () => {
  const link = new Link({ rateMbps: 8 });
  assert.equal(link.due(0, 1_000_000), 1000);
  assert.equal(link.due(0, 1_000_000), 2000);
});

test("through the proxy, a connection's first round trip takes 1 + handshakeRtts of the leg, the next one 1", async () => {
  const echo = net.createServer((s) => s.pipe(s)).listen(0, "127.0.0.1");
  await once(echo, "listening");
  const legs = [{ name: "leg", target: `127.0.0.1:${echo.address().port}`, rttMs: 60, handshakeRtts: 2 }];
  const proxy = spawn(process.execPath, [fileURLToPath(new URL("../lib/proxy.mjs", import.meta.url)), JSON.stringify(legs)], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    const [line] = await once(proxy.stdout, "data");
    const socket = net.connect(JSON.parse(line).leg, "127.0.0.1");
    await once(socket, "connect");
    const trip = async () => {
      const t0 = performance.now();
      socket.write("x");
      await once(socket, "data");
      return performance.now() - t0;
    };
    const first = await trip();
    const next = await trip();
    // Never early; late by however busy the machine is.
    assert.ok(first >= 175 && first < 400, `first ${first}`);
    assert.ok(next >= 58 && next < 160, `next ${next}`);
    socket.destroy();
  } finally {
    proxy.stdin.end();
    echo.close();
  }
});

test("one ask that fails while others are still sent fails the loop, once all were asked, and not the process", async () => {
  const unhandled = [];
  const note = (e) => unhandled.push(e);
  process.on("unhandledRejection", note);
  try {
    let asked = 0;
    const ask = async (i) => {
      asked++;
      if (i === 1) throw new Error("the relay closed a device");
      return i;
    };
    await assert.rejects(openLoop(ask, 6, 10), /the relay closed a device/);
    assert.equal(asked, 6);
    assert.deepEqual(unhandled, []);
    assert.deepEqual(await openLoop(async (i) => i, 3, 1), [0, 1, 2]);
  } finally {
    process.off("unhandledRejection", note);
  }
});

test("percentiles and speeds", () => {
  const s = summary(Array.from({ length: 101 }, (_, i) => 100 - i));
  assert.deepEqual(s, { n: 101, p50: 50, p95: 95, p99: 99, min: 0, max: 100 });
  assert.equal(summary([]).p50, null);
  assert.equal(mbps(10_000_000, 1000), 10);
});

test("a comparison says how many times better, whichever way better is", () => {
  const run = (ms, speed) => ({
    commit: "0123456789",
    scale: "full",
    host: { cpu: "x", cpus: 4 },
    cells: [{ relay: "cf", rtt_ms: 80, metrics: [metric("a", "ms", "lower", { p50: ms, p99: ms * 2 }), metric("b", "MB/s", "higher", { p50: speed, p99: speed })] }],
  });
  const text = compare(run(100, 10), run(50, 30));
  assert.match(text, /`cf 80 ms a` p50 \| ms \| 100 \| 50 \| 2\.00×/);
  assert.match(text, /`cf 80 ms a` p99 \| ms \| 200 \| 100 \| 2\.00×/);
  assert.match(text, /`cf 80 ms b` p50 \| MB\/s \| 10 \| 30 \| 3\.00×/);
  assert.doesNotMatch(text, /`cf 80 ms b` p99/, "a fast tail says nothing of a speed");
  assert.doesNotMatch(text, /different machines/);
  assert.match(compare({ ...run(1, 1), scale: "quick" }, run(1, 1)), /different machines/);
});

test("rounds become their middle one, and say how far apart they were", () => {
  const taken = (p50, p99, rate) => [metric("m", "ms", "lower", { n: 10, p50, p95: p50, p99, min: 1, max: p99 }, { rate, note: "n", rtt: { p50 } })];
  const [m] = combine([taken(10, 20, 3), taken(11, 900, 1), taken(12, 22, 2)]);
  assert.deepEqual([m.n, m.p50, m.p99, m.min, m.max], [30, 11, 22, 1, 900]);
  assert.deepEqual(m.over_rounds, { p50: [10, 12], p95: [10, 12], p99: [20, 900] });
  assert.deepEqual(m.extra, { rate: 2, note: "n", rtt: { p50: 11 } });
});

test("a change within the rounds' own range is not called real", () => {
  const run = (lo, hi, more) => ({ commit: "0000000", scale: "full", rounds: 3, host: { cpu: "x", cpus: 1 }, cells: [{ relay: "cf", rtt_ms: 0, metrics: [{ id: "m", unit: "ms", better: "lower", p50: (lo + hi) / 2, over_rounds: { p50: [lo, hi] } }] }], ...more });
  assert.match(compare(run(10, 14), run(12, 15)), /\| no \|/);
  assert.match(compare(run(10, 14), run(5, 7)), /2\.00× \| yes \|/);
  const once = compare(run(10, 14), run(9.99, 9.99, { rounds: 1 }));
  assert.match(once, /\| – \|\n/, "one round has no range of its own");
  assert.match(once, /One round on a side/);
});

test("runs on several boxes are one side, as wide as all their rounds", () => {
  const run = (lo, hi, more) => ({ commit: "0000000", scale: "full", rounds: 3, host: { cpu: "x", cpus: 1 }, cells: [{ relay: "cf", rtt_ms: 0, metrics: [{ id: "m", unit: "ms", better: "lower", p50: (lo + hi) / 2, over_rounds: { p50: [lo, hi] } }] }], ...more });
  const before = pool([run(10, 12), run(14, 16)]);
  assert.deepEqual([before.cells[0].metrics[0].p50, before.cells[0].metrics[0].over_rounds.p50], [13, [10, 16]]);
  assert.match(compare(before, run(8, 11)), /\| no \|/, "faster than one box, not than the other");
  assert.match(compare(before, run(6, 7)), /\| yes \|/);
  assert.throws(() => pool([run(1, 2), run(1, 2, { commit: "1111111" })]), /different code/);
  assert.throws(() => pool([run(1, 2, { pill_link_commit: "2222222" }), run(1, 2, { pill_link_commit: "3333333" })]), /different code/, "the same hub behind another relay");
  assert.throws(() => pool([run(1, 2, { pill_link_commit: null, vendored_pill_link: "2222222/a" }), run(1, 2, { pill_link_commit: null, vendored_pill_link: "2222222/b" })]), /different code/, "another vendored copy, behind a relay nobody named");
  assert.throws(() => pool([run(1, 2), run(1, 2, { scale: "quick" })]), /different machines/);
  assert.throws(() => pool([run(1, 2), run(1, 2, { cells: [] })]), /measured different things/);
  assert.throws(() => pool([run(1, 2), run(1, 2, { network: { rate_mbps: 50 } })]), /--rate-mbps/);
  assert.throws(() => pool([run(1, 2, { suite: "a" }), run(1, 2, { suite: "b" })]), /not runs of one benchmark: a, b/);
  assert.match(compare(pool([run(4, 4, { rounds: 1 }), run(5, 5, { rounds: 1 })]), run(1, 2)), /\| yes \|/, "two runs of one round are two rounds");
});

test("a comparison says what it cannot compare", () => {
  const run = (ids, more) => ({ suite: "a", commit: "0000000", scale: "full", rounds: 3, host: { cpu: "x", cpus: 1 }, cells: [{ relay: "cf", rtt_ms: 0, metrics: ids.map((id) => ({ id, unit: "ms", better: "lower", p50: 1 })) }], ...more });
  const text = compare(run(["kept", "gone"]), run(["kept", "new"]));
  assert.match(text, /Only in before: `cf 0 ms gone`\./);
  assert.match(text, /Only in after: `cf 0 ms new`\./);
  assert.doesNotMatch(compare(run(["kept"]), run(["kept"])), /Only in|different --/);
  assert.match(compare(run(["kept"], { network: { html_delay_ms: 0 } }), run(["kept"], { network: { html_delay_ms: 200 } })), /different --html-delay-ms \(0 and 200\)/);
  assert.match(compare(run(["kept"], { network: { rate_mbps: null } }), run(["kept"], { network: { rate_mbps: 50 } })), /different --rate-mbps \(0 and 50\)/);
  assert.throws(() => compare(run(["kept"]), run(["kept"], { suite: "b" })), /not runs of one benchmark: a, b/);
});

test("the self-hosted relay is named by the copy it is built from, not by the Cloudflare relay's commit", () => {
  const run = (more) => ({ title: "T", commit: "1111111aa", started: "", scale: "full", rounds: 1, host: { cpu: "x", cpus: 1 }, cells: [], ...more });
  const both = { pill_link_commit: "2222222bb", vendored_pill_link: "3333333/444444444444" };
  assert.match(markdown(run(both)), /Cloudflare relay: pill-link `2222222bb` · hub and self-hosted relay: vendor\/pill-link `3333333\/444444444444`/);
  assert.match(compare(run({ pill_link_commit: "2222222bb" }), run(both)), /^1111111 \(Cloudflare relay: pill-link 2222222; hub and self-hosted relay: vendor\/pill-link of 1111111\) → 1111111 \(.*vendor\/pill-link 3333333\/444444444444\)\./);
  const unnamed = { ...both, pill_link_commit: null };
  assert.match(markdown(run(unnamed)), /Cloudflare relay: pill-link `unknown` · hub and self-hosted relay: vendor\/pill-link `3333333\/444444444444`/);
  assert.match(compare(run(unnamed), run(both)), /^1111111 \(Cloudflare relay: pill-link unknown; hub and self-hosted relay: vendor\/pill-link 3333333\/444444444444\) → 1111111 \(Cloudflare relay: pill-link 2222222;/);
  assert.match(compare(run(), run()), /^1111111 → 1111111\./, "a relay's own run is its own commit");
  assert.doesNotMatch(markdown(run()), /Cloudflare relay/);
});

test("what a command costs on its way up is told against its JSON, whatever the encoder does to it", () => {
  const frame = { t: "cmd", id: "01MB0X8V0M4XN73CTF13R4RMMM", name: "wiki.write", args: { body: "Größe, naïve, 二 and the same words again. ".repeat(200) } };
  const json = Buffer.from(JSON.stringify(frame));
  const plain = Buffer.concat([Buffer.from([1, 0]), json]);
  const deflated = Buffer.concat([Buffer.from([1, 1]), deflateRawSync(json, { level: 1 })]);
  assert.equal(plainBytes(frame), plain.length);
  /** As the tunnel sends `message`: in fragments, each with a kind byte and a tag. */
  const sent = (message, fragment) => {
    const frames = Math.ceil(message.length / fragment);
    return { sentBytes: message.length + frames * 17, frames, frame };
  };
  assert.equal(upRatio(sent(plain, 4096)), 1);
  assert.equal(upRatio(sent(deflated, 4096)), deflated.length / plain.length);
  assert.ok(upRatio(sent(deflated, 4096)) < 0.1);
});

test("two suites given one run id write two files", () => {
  const at = { out: "/r", started: new Date("2026-12-29T18:00:00Z"), commit: "0123456789" };
  assert.equal(resultBase({ ...at, suite: "e2e", runId: "x" }), "/r/x-e2e");
  assert.equal(resultBase({ ...at, suite: "app-boot", runId: "x" }), "/r/x-app-boot");
  assert.equal(resultBase({ ...at, suite: "e2e" }), "/r/2026-12-29-e2e-0123456");
});

test("the vendored pill-link is named by its last upstream commit and by what its crates hold", () => {
  const dir = mkdtempSync(join(tmpdir(), "vendored-"));
  try {
    mkdirSync(join(dir, "crates/client/src"), { recursive: true });
    writeFileSync(join(dir, "README.md"), "## Since then: cards (pill-link `aaaaaaa`)\n\n## Since then: slow links (pill-link `bbbbbbb`)\n\n## What changed in the copy\n");
    writeFileSync(join(dir, "crates/client/src/lib.rs"), "one");
    const was = vendored(dir);
    assert.match(was, /^bbbbbbb\/[0-9a-f]{12}$/);
    assert.equal(vendored(dir), was);
    writeFileSync(join(dir, "crates/client/src/lib.rs"), "two");
    assert.notEqual(vendored(dir), was);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(vendored(fileURLToPath(new URL("../../../vendor/pill-link", import.meta.url))), /^[0-9a-f]{7,40}\/[0-9a-f]{12}$/, "the README still says which commit it took");
});
