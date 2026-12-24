import { test } from "node:test";
import assert from "node:assert/strict";

import { PROD_RELAY, expandTransports, isProdRelay, liveCalibration, parseArgs, summarize } from "../run.mjs";

test("arguments and transport aliases", () => {
  assert.deepEqual(parseArgs(["--runs=3", "--no-profile", "--keep-hub", "stray"]), { runs: "3", profile: false, "keep-hub": true });
  assert.deepEqual(expandTransports("lan,tailscale,pill-link-local,pill-link-wan,pill-link-live-cal"), ["lan", "tailscale-local", "tailscale-wan", "pill-link-eu", "pill-link-dubai", "pill-link-live-cal"]);
  assert.deepEqual(expandTransports("pill-link,lan"), ["lan", "pill-link-eu", "pill-link-dubai"]);
  assert.throws(() => expandTransports("carrier-pigeon"));
});

test("live calibration: off by default, asked for by name, --live-calibration or --live-relay-url", () => {
  const base = expandTransports("lan,tailscale,pill-link");
  const live = (argv, list = base) => liveCalibration(parseArgs(argv), list);
  // The default transports (and the pill-link alias) dial no live relay.
  assert.ok(!base.includes("pill-link-live-cal"));
  assert.deepEqual(live([]), { transports: base, url: null });
  // A non-production relay: added in ALL's order, at its origin, no extra flag.
  assert.deepEqual(live(["--live-relay-url=https://relay.staging.example/some/path"]), { transports: [...base, "pill-link-live-cal"], url: "https://relay.staging.example" });
  assert.deepEqual(live(["--live-relay-url=http://127.0.0.1:8787"], ["lan"]), { transports: ["lan", "pill-link-live-cal"], url: "http://127.0.0.1:8787" });
  // --no-live-calibration wins over everything else.
  assert.deepEqual(live(["--no-live-calibration", "--live-relay-url=https://relay.staging.example"], expandTransports("lan,pill-link-live-cal")), { transports: ["lan"], url: null });
  assert.throws(() => live(["--live-relay-url"]), /needs a value/);
  assert.throws(() => live(["--live-relay-url=not a url"]), /not a URL/);
  assert.throws(() => live(["--live-relay-url=ftp://relay.example"]), /http\(s\) only/);
});

test("live calibration against production pill.link needs --allow-prod-relay", () => {
  const base = expandTransports("lan,pill-link");
  assert.equal(PROD_RELAY, "https://pill.link");
  for (const url of ["https://pill.link", "https://PILL.LINK/", "https://pill.link.", "https://eu.pill.link"]) assert.ok(isProdRelay(url), url);
  for (const url of ["https://notpill.link", "https://pill.link.example", "http://127.0.0.1:8787"]) assert.ok(!isProdRelay(url), url);
  // Every way of asking that lands on production is refused without the flag...
  for (const argv of [["--live-calibration"], ["--live-relay-url=https://pill.link"], ["--live-relay-url=https://eu.pill.link"]]) {
    assert.throws(() => liveCalibration(parseArgs(argv), base), /--allow-prod-relay/, argv.join(" "));
  }
  assert.throws(() => liveCalibration(parseArgs([]), expandTransports("lan,pill-link-live-cal")), /--allow-prod-relay/);
  // ...and runs with it.
  assert.deepEqual(liveCalibration(parseArgs(["--live-calibration", "--allow-prod-relay"]), base), { transports: [...base, "pill-link-live-cal"], url: "https://pill.link" });
  assert.deepEqual(liveCalibration(parseArgs(["--allow-prod-relay"]), expandTransports("lan,pill-link-live-cal")), { transports: ["lan", "pill-link-live-cal"], url: "https://pill.link" });
  // --allow-prod-relay alone asks for nothing.
  assert.deepEqual(liveCalibration(parseArgs(["--allow-prod-relay"]), base), { transports: base, url: null });
});

test("a cell's summary: medians, p95, a capped run's extrapolated wall, the median run's counts", () => {
  const run = (MBps, wall, extra = {}) => ({ MBps, wall_ms: wall, ttfb_ms: 5, wire_amp: 1.4, cpu: { crypto_ms: MBps }, do: { n: MBps }, capped: false, ...extra });
  const s = summarize([run(2, 500), run(1, 1000), run(3, 333)]);
  assert.equal(s.MBps.median, 2);
  assert.equal(s.wall_ms.median, 500);
  assert.equal(s.cpu.crypto_ms, 2);
  assert.equal(s.do.n, 2);
  const capped = summarize([run(0.2, 180_000, { capped: true, extrapolated_wall_ms: 262_144 })]);
  assert.equal(capped.wall_ms.median, 262_144);
});
