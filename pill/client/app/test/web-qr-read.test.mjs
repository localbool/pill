// What a scanned code is taken for (`home/SignIn.tsx`, `readCode`), on every kind of page it is scanned on; what is said
// when a camera can't be had, in a browser and in the apps; and the parts of a frame the app's own decoder reads
// (`home/qrDecode.ts`). No page: the camera itself is `web-qr-scan.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const KEY = "hpk_0123456789abcdef0123";
const LINK = `#k=${KEY}&t=pd_x`;
const RELAY = (() => {
  const v = JSON.parse(readFileSync(new URL("../../../vendor/pill-link/web/test/vectors.json", import.meta.url), "utf8"));
  return `https://pill.link/pair/${v.hub_id}#k=${v.hub_key}&t=pd_x`;
})();

const signIn = await load("home/SignIn", {
  "solid-js": "const Show = null, createSignal = null, flush = null, onCleanup = null, onSettled = null;",
  "@pill/sync": [
    'import { isLanHost, isLoopbackHost, isTailnetHost, pageIsSecure, withScheme } from "../../../sync/src/routes";',
    'import { PairLinkError, parsePairLink, relayLineUrl } from "../../../sync/src/relay";',
    "const PairError = Error, pair = null, relaySocket = null, signOutDevice = null, pairRelay = null;",
  ].join("\n"),
  "../ui": 'const LOCKUP = "";',
  "../kit/Making": "const Sweep = null;",
  "../kit/pieces": "const REVIEW = false;",
  // The app's own reading of a code's text, and which app it is said by each test.
  "../platform": 'import { parsePairingText } from "../platform/deepLink";\nclass QrScanError extends Error {}\nconst getPlatform = () => ({});\nconst isConnectOnly = () => globalThis.__connectOnly === true;',
  "./legal": "const LEGAL_LINKS = [];",
  "./PairCapsule": "const PairCapsule = null;",
});

function pageAt(origin, app = false) {
  const u = new URL(origin);
  Object.defineProperty(globalThis, "location", { value: { protocol: u.protocol, origin: u.origin, href: u.href, host: u.host, hostname: u.hostname, pathname: "/" }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: app ? "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X)" : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 }, configurable: true, writable: true });
  globalThis.__connectOnly = app;
}
const { NEAR_CODE, NOT_A_LINK, readCode, scanFaultWords } = signIn;

test("a pairing link's code is taken on app.pill.link, on a hub's own page and in the phone app alike", () => {
  for (const [origin, app] of [["https://app.pill.link/", false], ["https://mbp.tail1234.ts.net/", false], ["capacitor://localhost/", true], ["https://localhost/", true]]) {
    pageAt(origin, app);
    for (const [text, at] of [
      [`https://hub.example.com/${LINK}`, "https://hub.example.com"],
      [`  https://hub.example.com/${LINK}  `, "https://hub.example.com"],
      // The tailnet's plain address reaches it from anywhere on the tailnet: whether this page may is the pairing's to say.
      [`http://100.64.0.10:7420/${LINK}`, "http://100.64.0.10:7420"],
    ]) {
      const got = readCode(text);
      assert.equal(typeof got, "object", `${origin} ${text}: ${got}`);
      assert.equal(got.at, at);
      assert.deepEqual([got.link.k, got.link.t], [KEY, "pd_x"]);
    }
  }
});

test("a code that only works near the computer it came from says so at once, as a pasted link does, in a browser and in the app", () => {
  for (const [origin, app] of [["https://app.pill.link/", false], ["capacitor://localhost/", true], ["https://localhost/", true]]) {
    pageAt(origin, app);
    for (const near of [`http://127.0.0.1:7420/${LINK}`, `http://localhost:7420/${LINK}`, `http://[::1]:7420/${LINK}`, `http://192.168.1.20:7420/${LINK}`, `http://10.0.0.4:7420/${LINK}`, `http://studio.local:7420/${LINK}`]) {
      assert.equal(readCode(near), NEAR_CODE, `${origin} ${near}`);
    }
  }
  // A page that came from this machine: its hub may be the one named.
  pageAt("http://localhost:5173/");
  assert.equal(readCode(`http://127.0.0.1:7420/${LINK}`).at, "http://127.0.0.1:7420");
  assert.equal(readCode(`http://192.168.1.20:7420/${LINK}`), NEAR_CODE);
});

test("any other code is no pairing link, and none is ever followed", () => {
  pageAt("https://app.pill.link/");
  for (const other of [null, "", "hello", "https://example.com/", "https://example.com/#top", "WIFI:S:Studio;T:WPA;P:secret;;", `http://hub.example.com/${LINK}`, `https://secrets.pill.link/${LINK}`, `https://pill.link/secret${LINK}`, `javascript:alert(1)${LINK}`, "tel:+15550100"]) {
    assert.equal(readCode(other), NOT_A_LINK, String(other));
  }
});

test("pill.link's own code, as Settings, Devices makes it, is taken whole", () => {
  for (const [origin, app] of [["https://app.pill.link/", false], ["capacitor://localhost/", true]]) {
    pageAt(origin, app);
    const got = readCode(RELAY);
    assert.equal(typeof got, "object", String(got));
    assert.equal(got.at, "https://pill.link");
    assert.equal(got.link.raw, signIn.linkIn(RELAY).link.raw, "as a pasted one is read");
  }
});

test("no camera: a browser's own words in a browser, the device's in the app", () => {
  pageAt("https://app.pill.link/");
  assert.equal(scanFaultWords("denied"), "Pill can't use the camera. Allow it in your browser's settings, or paste the pairing link.");
  assert.equal(scanFaultWords("busy"), "Something else is using the camera. Close it and try again.");
  assert.equal(scanFaultWords("unavailable"), "This device has no camera to scan with. Paste the pairing link instead.");
  assert.equal(scanFaultWords("error"), "Couldn't open the camera. Try again, or paste the pairing link.");
  pageAt("capacitor://localhost/", true);
  assert.equal(scanFaultWords("denied"), "Pill can't use the camera. Allow it in this iPhone's settings, or use a pairing link.");
  assert.equal(scanFaultWords("busy"), "Couldn't open the camera while something else is open. Close it and try again.");
});

test("the app's own decoder reads the whole frame, brought down, and its middle, never enlarged", async () => {
  const { partOf } = await load("home/qrDecode");
  assert.deepEqual(partOf(1280, 720, false), { x: 0, y: 0, w: 1280, h: 720, scale: 0.625 });
  assert.deepEqual(partOf(640, 480, false), { x: 0, y: 0, w: 640, h: 480, scale: 1 });
  assert.deepEqual(partOf(1280, 720, true), { x: 320, y: 40, w: 640, h: 640, scale: 1 });
  assert.deepEqual(partOf(720, 1280, true), { x: 40, y: 320, w: 640, h: 640, scale: 1 });
  assert.deepEqual(partOf(320, 240, true), { x: 40, y: 0, w: 240, h: 240, scale: 1 });
});
