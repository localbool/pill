// Tailscale addresses as the hub reads them (`file_stream.rs` `allowed_peer`, `api.rs` `near_host`), the kind a feed
// at one reads as, the scheme a typed one is given, and whether the page is a secure context.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isLanHost, kindOfFeed, mixedContentBlocked, needsE2e, pageIsSecure, withScheme } from "../src/routes.js";
import { isTailnetHost, isTailscaleIp } from "../src/tailnet.js";

test("isTailscaleIp: 100.64.0.0/10 and fd7a:115c:a1e0::/48, bracketed or not, any case; their neighbours never", () => {
  for (const ip of ["100.64.0.0", "100.64.0.1", "100.100.100.100", "100.64.0.10", "100.127.255.255", "fd7a:115c:a1e0::1", "[fd7a:115c:a1e0::1]", "FD7A:115C:A1E0:ab12::9", "fd7a:115c:a1e0::"]) {
    assert.ok(isTailscaleIp(ip), ip);
  }
  for (const ip of ["100.63.255.255", "100.128.0.0", "100.128.0.1", "100.64.0.256", "100.64.0", "10.0.0.1", "127.0.0.1", "fd7a:115c:a1e1::1", "fd7a:115c::1", "fd00::1", "fe80::1", "", "100.64.0.1.example.com", "hub.ts.net"]) {
    assert.ok(!isTailscaleIp(ip), ip);
  }
  // As a URL spells them.
  assert.ok(isTailscaleIp(new URL("http://[FD7A:115C:A1E0:0:0:0:0:1]:7420/").hostname));
  assert.ok(isTailscaleIp(new URL("http://100.64.0.10:7420/").hostname));
});

test("a leading-zero octet is no address here: a URL reads it as octal (100.077.0.1 is 100.63.0.1)", () => {
  for (const ip of ["100.077.0.1", "100.064.0.1", "0100.64.0.1", "100.64.00.1", "100.64.0.01"]) assert.ok(!isTailscaleIp(ip), ip);
  assert.equal(new URL("http://100.077.0.1/").hostname, "100.63.0.1", "what the browser would dial");
  for (const ip of ["010.0.0.1", "192.168.01.2", "172.016.0.1"]) assert.ok(!isLanHost(ip), ip);
  assert.ok(isLanHost("10.0.0.1") && isLanHost("192.168.0.2") && isTailscaleIp("100.64.0.0"), "a plain 0 octet is still one");
  assert.equal(withScheme("100.077.0.1:7420"), "https://100.077.0.1:7420", "not given plain http");
  assert.equal(withScheme("192.168.01.2"), "https://192.168.01.2");
  assert.notEqual(kindOfFeed("ws://100.077.0.1:7420/"), "tailscale", "the URL reads it as 100.63.0.1, off the tailnet");
});

test("isTailnetHost: a Tailscale address, a MagicDNS name or a .tail name", () => {
  for (const host of ["100.101.1.2", "[fd7a:115c:a1e0::2]", "mbp.tail1234.ts.net", "MBP.TAIL1234.TS.NET.", "hub.tail"]) assert.ok(isTailnetHost(host), host);
  for (const host of ["hub.example.com", "ts.net.example.com", "tail", "192.168.1.2", "100.128.0.1"]) assert.ok(!isTailnetHost(host), host);
});

test("kindOfFeed: a Tailscale address reads as the tailnet, before the local network", () => {
  assert.equal(kindOfFeed("ws://100.64.0.10:7420/"), "tailscale");
  assert.equal(kindOfFeed("ws://[fd7a:115c:a1e0::1]:7420/"), "tailscale");
  assert.equal(kindOfFeed("ws://[fd12:3456::1]:7420/"), "lan");
  assert.equal(kindOfFeed("ws://100.128.0.1:7420/"), "custom");
  assert.equal(kindOfFeed("ws://192.168.1.2:7420/"), "lan");
  assert.equal(kindOfFeed("wss://mbp.tail1234.ts.net/"), "tailscale");
  // Still mixed content under https, and still end to end: plain is plain, whatever carries it.
  const r = { id: "t", kind: kindOfFeed("ws://100.101.1.2:7420/"), url: "ws://100.101.1.2:7420/" };
  assert.equal(mixedContentBlocked(r, true), true);
  assert.equal(mixedContentBlocked(r, false), false);
  assert.equal(needsE2e(r), true);
});

test("withScheme: plain http for this machine, the local network and a Tailscale address; https for any other", () => {
  const cases: Array<[string, string]> = [
    ["100.64.0.10:7420", "http://100.64.0.10:7420"],
    ["100.64.0.10:7420/#k=hpk_x&t=y", "http://100.64.0.10:7420/#k=hpk_x&t=y"],
    ["100.64.0.1", "http://100.64.0.1"],
    ["[fd7a:115c:a1e0::1]:7420", "http://[fd7a:115c:a1e0::1]:7420"],
    ["fd7a:115c:a1e0::1", "http://[fd7a:115c:a1e0::1]"],
    ["localhost:7420", "http://localhost:7420"],
    ["192.168.1.20:7420", "http://192.168.1.20:7420"],
    ["100.128.0.1:7420", "https://100.128.0.1:7420"],
    ["hub.example.com", "https://hub.example.com"],
    ["mbp.tail1234.ts.net", "https://mbp.tail1234.ts.net"],
    ["  hub.tail  ", "https://hub.tail"],
    ["https://100.64.0.1", "https://100.64.0.1"],
    ["http://hub.example.com", "http://hub.example.com"],
  ];
  for (const [typed, want] of cases) assert.equal(withScheme(typed), want, typed);
});

test("pageIsSecure: never on http, nor in an app's own scheme; isSecureContext otherwise", () => {
  const g = globalThis as { isSecureContext?: boolean; location?: unknown };
  const had = { secure: Object.getOwnPropertyDescriptor(g, "isSecureContext"), location: Object.getOwnPropertyDescriptor(g, "location") };
  const set = (secure: boolean | undefined, protocol: string | undefined) => {
    Object.defineProperty(g, "isSecureContext", { value: secure, configurable: true, writable: true });
    Object.defineProperty(g, "location", { value: protocol === undefined ? undefined : { protocol }, configurable: true, writable: true });
  };
  try {
    set(true, "https:");
    assert.equal(pageIsSecure(), true);
    set(true, "http:");
    assert.equal(pageIsSecure(), false, "localhost over http is a secure context, yet refuses nothing");
    set(true, "capacitor:");
    assert.equal(pageIsSecure(), false);
    set(true, "tauri:");
    assert.equal(pageIsSecure(), false);
    set(false, "https:");
    assert.equal(pageIsSecure(), false);
    set(undefined, "https:");
    assert.equal(pageIsSecure(), true);
    set(undefined, undefined);
    assert.equal(pageIsSecure(), false);
  } finally {
    for (const [key, d] of [["isSecureContext", had.secure], ["location", had.location]] as const) {
      if (d) Object.defineProperty(g, key, d);
      else delete (g as Record<string, unknown>)[key];
    }
  }
});
