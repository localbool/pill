// The sign-in page's reads of an address and a pairing link (`home/SignIn.tsx`), with no page: plain http to another
// machine refused before anything is sent on an https page (`mixedContent`, with no fetch and no pairing line), and a
// direct pairing link to another address held to the rule every other reader of one keeps (`parsePairLink`: plain
// http only to this machine or the tailnet), so a plain local-network or public link fails closed (`badLink`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const KEY = "hpk_0123456789abcdef0123";
const TAIL = "100.64.0.10:7420";

/** What the page asked for, and every pairing line opened: both stood in. */
const seen = { fetched: [], paired: [] };
globalThis.fetch = async (url) => {
  seen.fetched.push(String(url));
  return new Response(JSON.stringify({ url: "/" }), { status: 200, headers: { "content-type": "application/json" } });
};
globalThis.__pair = async (url, token, name, key) => {
  seen.paired.push(url);
  return { token: "pd_dev", device: "dev_1", hub_key: key };
};

const signIn = await load("home/SignIn", {
  "solid-js": "const Show = null, createSignal = null, onSettled = null;",
  "@pill/sync": [
    'import { isLoopbackHost, pageIsSecure, withScheme } from "../../../sync/src/routes";',
    'import { PairLinkError, parsePairLink, relayLineUrl } from "../../../sync/src/relay";',
    "class PairError extends Error { constructor(m, refused) { super(m); this.refused = refused; } }",
    "const pair = (...a) => globalThis.__pair(...a);",
    'const pairRelay = async () => { throw new Error("no relay here"); };',
  ].join("\n"),
  "../ui": 'const LOCKUP = "";',
  "../kit/Making": "const Sweep = null;",
  "../platform": "class QrScanError extends Error {}\nconst getPlatform = () => ({});\nconst isConnectOnly = () => globalThis.__connectOnly === true;\nconst parsePairingText = () => null;",
  "./legal": "const LEGAL_LINKS = [];",
  "./PairCapsule": "const PairCapsule = null;",
});

/** This page as loaded from `origin`: its address and whether the browser calls it secure. */
function pageAt(origin) {
  const u = new URL(origin);
  Object.defineProperty(globalThis, "location", { value: { protocol: u.protocol, origin: u.origin, href: u.href, host: u.host, pathname: "/" }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "isSecureContext", { value: u.protocol === "https:", configurable: true, writable: true });
  seen.fetched.length = 0;
  seen.paired.length = 0;
}

test("mixedContent and refusesPlain: an https browser page refuses plain http to another machine, never to this one; the apps never", () => {
  pageAt("https://pill.test/");
  globalThis.__connectOnly = false;
  assert.equal(signIn.refusesPlain(), true);
  assert.equal(signIn.mixedContent(new URL(`http://${TAIL}`)), true);
  assert.equal(signIn.mixedContent(new URL(`ws://${TAIL}/`)), true);
  assert.equal(signIn.mixedContent(new URL("http://192.168.1.20:7420")), true);
  assert.equal(signIn.mixedContent(new URL("http://127.0.0.1:7420")), false, "this machine is never mixed content");
  assert.equal(signIn.mixedContent(new URL("http://localhost:7420")), false);
  assert.equal(signIn.mixedContent(new URL("https://mbp.tail1234.ts.net")), false);
  assert.equal(signIn.mixedContent(new URL(`http://${TAIL}`), false), false, "a page that does not refuse");
  // The iOS and Android apps: their own transport rules decide, so nothing is refused here.
  globalThis.__connectOnly = true;
  assert.equal(signIn.refusesPlain(), false);
  globalThis.__connectOnly = false;
  // A page loaded over plain http, or the desktop app's own scheme: never.
  pageAt(`http://${TAIL}/`);
  assert.equal(signIn.refusesPlain(), false);
  pageAt("tauri://localhost/");
  assert.equal(signIn.refusesPlain(), false);
});

test("relayPieces: a relay's origin breaks between its names, the last two in one piece, and joins to what it was", () => {
  const of = (origin) => {
    const { scheme, host } = signIn.relayPieces(origin);
    assert.equal(scheme + host.join(""), origin, "nothing added, nothing lost");
    return [scheme, ...host];
  };
  assert.deepEqual(of("https://relay.harbour-studio.example"), ["https://", "relay.", "harbour-studio.example"]);
  assert.deepEqual(of("https://a.b.harbour-studio.example:8443"), ["https://", "a.", "b.", "harbour-studio.example:8443"]);
  // A name made to look like pill.link at a glance: what it really belongs to is still one piece, at the end.
  assert.deepEqual(of("https://pill.link.evil.example"), ["https://", "pill.", "link.", "evil.example"]);
  assert.deepEqual(of("http://localhost:7421"), ["http://", "localhost:7421"]);
  assert.deepEqual(of("http://[::1]:7421"), ["http://", "[::1]:7421"]);
});

test("ask: a plain tailnet address on an https page is mixedContent before anything is fetched", async () => {
  pageAt("https://pill.test/");
  globalThis.__connectOnly = false;
  for (const typed of [TAIL, `http://${TAIL}`, `http://${TAIL}/hub`, "[fd7a:115c:a1e0::1]:7420"]) {
    assert.equal(await signIn.ask(typed), "mixedContent", typed);
    assert.equal(await signIn.ask(typed, true), "mixedContent", typed);
  }
  assert.deepEqual(seen.fetched, [], "no fetch was made");
  // The tailnet's https name is asked as ever.
  const got = await signIn.ask("mbp.tail1234.ts.net", true);
  assert.equal(got.url, "wss://mbp.tail1234.ts.net/");
  assert.deepEqual(seen.fetched, ["https://mbp.tail1234.ts.net/pill.json"]);
  // From a plain http page (the tailnet address opened directly), the same address is asked, over plain http.
  pageAt(`http://${TAIL}/`);
  const plain = await signIn.ask(TAIL, true);
  assert.equal(plain.url, `ws://${TAIL}/`);
  assert.deepEqual(seen.fetched, [`http://${TAIL}/pill.json`]);
});

test("pairWith: a tailnet pairing link on an https page is refused as mixedContent with no fetch and no pairing line", async () => {
  pageAt("https://pill.test/");
  globalThis.__connectOnly = false;
  const pasted = signIn.linkIn(`http://${TAIL}/#k=${KEY}&t=pd_x`);
  assert.equal(pasted.at, `http://${TAIL}`, "the link's own address, not this page's");
  assert.equal(await signIn.pairWith(pasted.link, pasted.at), "mixedContent");
  // Typed with no scheme, as a person pastes it: plain http for a tailnet address, the same refusal.
  const bare = signIn.linkIn(`${TAIL}/#k=${KEY}&t=pd_x`);
  assert.equal(bare.at, `http://${TAIL}`);
  assert.equal(await signIn.pairWith(bare.link, bare.at), "mixedContent");
  assert.deepEqual(seen.fetched, []);
  assert.deepEqual(seen.paired, []);
  // mixedContent sends the screen back to sign in, saying why (main.tsx's onRefused), like a refusal the hub gave.
  assert.equal(signIn.refusedPairing("mixedContent"), false, "not the hub's refusal: the link itself is still good elsewhere");
});

test("pairWith: a direct link to another address with plain http beyond this machine and the tailnet fails closed as badLink", async () => {
  for (const origin of ["https://pill.test/", "http://127.0.0.1:7420/", "capacitor://localhost/"]) {
    pageAt(origin);
    globalThis.__connectOnly = origin.startsWith("capacitor:");
    for (const typed of [`http://192.168.1.20:7420/#k=${KEY}&t=pd_x`, `192.168.1.20:7420/#k=${KEY}&t=pd_x`, `http://hub.example.com/#k=${KEY}&t=pd_x`, `http://[fd12:3456::1]:7420/#k=${KEY}&t=pd_x`]) {
      const got = signIn.linkIn(typed);
      assert.ok(got, typed);
      assert.equal(await signIn.pairWith(got.link, got.at), "badLink", `${origin} ${typed}`);
    }
    assert.deepEqual(seen.fetched, [], `${origin}: nothing fetched`);
    assert.deepEqual(seen.paired, [], `${origin}: no pairing line`);
  }
  globalThis.__connectOnly = false;
});

test("pairWith: the tailnet, this machine and https still pair; a link this page was opened at pairs with the page's own address", async () => {
  // In the app (its own scheme), a plain tailnet link pairs: WireGuard carries it.
  pageAt("capacitor://localhost/");
  globalThis.__connectOnly = true;
  const tail = signIn.linkIn(`http://${TAIL}/#k=${KEY}&t=pd_x`);
  assert.deepEqual(await signIn.pairWith(tail.link, tail.at), { url: `ws://${TAIL}/`, token: "pd_dev", device: "dev_1" });
  assert.deepEqual(seen.paired, [`ws://${TAIL}/`]);
  const tls = signIn.linkIn(`https://192.168.1.20:7420/#k=${KEY}&t=pd_x`);
  assert.equal((await signIn.pairWith(tls.link, tls.at)).url, "wss://192.168.1.20:7420/", "https to the local network is not plain");
  globalThis.__connectOnly = false;
  // A page the hub serves on the local network, opened at its own pairing link: its own address, as it always did.
  pageAt("http://192.168.1.20:7420/");
  const own = await signIn.pairWith({ k: KEY, t: "pd_x" }, "http://192.168.1.20:7420");
  assert.equal(own.url, "ws://192.168.1.20:7420/");
  assert.deepEqual(seen.fetched, ["http://192.168.1.20:7420/pill.json"]);
  // Opened there, the link is kept whole (`takeOpenedLink` sets `raw`): still the page's own address.
  const opened = await signIn.pairWith({ k: KEY, t: "pd_y", raw: `http://192.168.1.20:7420/#k=${KEY}&t=pd_y` }, "http://192.168.1.20:7420");
  assert.equal(opened.url, "ws://192.168.1.20:7420/");
  // Pasted there, the same.
  const pasted = signIn.linkIn(`http://192.168.1.20:7420/#k=${KEY}&t=pd_z`);
  assert.equal((await signIn.pairWith(pasted.link, pasted.at)).url, "ws://192.168.1.20:7420/");
});
