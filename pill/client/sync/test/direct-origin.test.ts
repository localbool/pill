// Where a screen may read a file from the hub by plain HTTP (`/files/stream/<ticket>`): the hub's own `http(s)` address
// while the line is open straight to it, as the hub answers such reads (`file_stream.rs` `allowed_peer`): an `https`
// way (`tailscale serve`, the owner's TLS name) and this machine's plain address. Never through a relay, never on a way
// that goes end to end (`/e2e`: the local network, a plain way to another machine), and never with the line down. The
// page is told in every status (`Status.directHttpOrigin`).

import { test } from "node:test";
import assert from "node:assert/strict";

import { directHttpOriginOf } from "../src/engine.js";
import { VERSION } from "../src/frames.js";
import { startLocal } from "../src/local.js";
import type { Route } from "../src/routes.js";
import { until } from "./hub.js";

const RELAY = { relayUrl: "https://relay.example.com", hubKey: "A".repeat(43) };
const quick = { waitFirst: 20, waitMost: 100, dialMost: 2_000 };

const route = (kind: Route["kind"], url: string, extra: Partial<Route> = {}): Route => ({ id: `${kind}:${url}`, kind, url, ...extra });

test("an https way, or this machine's plain one, is read from by HTTP; a relay, the local network and plain ways elsewhere are not", () => {
  const cases: Array<[Route | null, string | null]> = [
    // This machine: plain `http://` is fine (the hub answers loopback).
    [route("local", "ws://127.0.0.1:7777/"), "http://127.0.0.1:7777"],
    [route("local", "ws://localhost:7777/"), "http://localhost:7777"],
    [route("local", "ws://[::1]:7777/"), "http://[::1]:7777"],
    [route("custom", "ws://127.0.0.2:7777/"), "http://127.0.0.2:7777"],
    // TLS ways: the tailnet's own name, the owner's own name, under a path kept.
    [route("tailscale", "wss://hub.tail1234.ts.net/"), "https://hub.tail1234.ts.net"],
    [route("custom", "wss://hub.tail/"), "https://hub.tail"],
    [route("custom", "wss://example.com:8443/hub/"), "https://example.com:8443/hub"],
    [route("local", "wss://localhost:7443/"), "https://localhost:7443"],
    // The local network goes end to end (`/e2e`), whatever its scheme: never by plain HTTP.
    [route("lan", "ws://192.168.1.5:7777/"), null],
    [route("lan", "wss://192.168.1.5:7777/"), null],
    // A plain way to another machine (a tailnet address, a name) is end to end too.
    [route("tailscale", "ws://100.101.1.2:7777/"), null],
    [route("custom", "ws://hub.example.com/"), null],
    // A relay: never.
    [route("relay", "wss://relay.example.com/line", { relay: RELAY }), null],
    // Nothing, or nothing that reads as an address.
    [null, null],
    [route("custom", "not a url"), null],
    [route("custom", "ftp://example.com/"), null],
    [route("custom", "wss://user:pw@example.com/"), null],
  ];
  for (const [r, want] of cases) assert.equal(directHttpOriginOf(r), want, JSON.stringify(r));
});

test("a plain way the hub lists at a Tailscale address is read from by HTTP only when the page is not secure", () => {
  const plain = route("tailscale", "ws://100.101.1.2:7777/");
  const v6 = route("tailscale", "ws://[fd7a:115c:a1e0::5]:7777/hub/");
  assert.equal(directHttpOriginOf(plain), null, "not told: as before");
  assert.equal(directHttpOriginOf(plain, { pageSecure: true }), null, "mixed content under https");
  assert.equal(directHttpOriginOf(plain, { pageSecure: false }), "http://100.101.1.2:7777");
  assert.equal(directHttpOriginOf(v6, { pageSecure: false }), "http://[fd7a:115c:a1e0::5]:7777/hub");
  // Typed by hand (proved end to end only), the local network, and plain ways just outside the tailnet: never.
  assert.equal(directHttpOriginOf(route("tailscale", "ws://100.101.1.2:7777/", { e2e: true }), { pageSecure: false }), null);
  assert.equal(directHttpOriginOf(route("lan", "ws://100.101.1.2:7777/"), { pageSecure: false }), null);
  for (const far of ["ws://100.63.255.255/", "ws://100.128.0.1/", "ws://[fd7a:115c:a1e1::1]/", "ws://192.168.1.5/", "ws://hub.example.com/"]) {
    assert.equal(directHttpOriginOf(route("custom", far), { pageSecure: false }), null, far);
  }
});

/** A hub that welcomes the line and answers nothing else: enough to open it. */
function welcoming(): typeof WebSocket {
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
    constructor(public url: string) {
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(data: Uint8Array) {
      if (this.readyState !== 1) throw new Error("closed");
      const said = JSON.parse(new TextDecoder().decode(data.subarray(2))) as { t: string; n?: number };
      if (said.t === "hello") setTimeout(() => this.say({ t: "welcome", member: "m", rev: 0, batch_ms: 10, screenful: 10, warm_most: 1, version: VERSION }), 0);
      else if (said.t === "ping") setTimeout(() => this.say({ t: "pong", n: said.n }), 0);
    }
    private say(body: object) {
      if (this.readyState === 1) this.onmessage?.({ data: frame(body) });
    }
    close(code = 1000, reason = "") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
  }
  return Socket as unknown as typeof WebSocket;
}

test("the engine says the hub's address while its line is open straight to it, and the page hears it in its status", async () => {
  const { pill, engine, close } = await startLocal({ url: "wss://pill.example.com/", token: "t", socket: welcoming(), locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open" && engine.welcomes >= 1, 5_000, "the line open");
    assert.equal(engine.directHttpOrigin(), "https://pill.example.com");
    await until(() => pill.status.directHttpOrigin === "https://pill.example.com", 5_000, "the page told");
  } finally {
    await close();
  }
  assert.equal(engine.directHttpOrigin(), null, "none once the line is down");
});

test("this machine's plain address is read from by HTTP", async () => {
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:7777/", token: "t", socket: welcoming(), locks: null, ...quick });
  try {
    await until(() => pill.status.line === "open", 5_000, "the line open");
    assert.equal(engine.directHttpOrigin(), "http://127.0.0.1:7777");
  } finally {
    await close();
  }
});

test("through a pill.link relay, and on the local network, the page is told there is no such address", async () => {
  for (const opts of [
    { url: "wss://relay.example.com/line", relay: RELAY },
    { url: "ws://192.168.1.5:7777/" },
  ]) {
    const { pill, engine, close } = await startLocal({ ...opts, token: "t", socket: welcoming(), locks: null, ...quick });
    try {
      await until(() => pill.status.line === "open", 5_000, "the line open");
      assert.equal(engine.directHttpOrigin(), null, opts.url);
      assert.equal(pill.status.directHttpOrigin ?? null, null, opts.url);
    } finally {
      await close();
    }
  }
});
