// Which phone's browser is offered Pill's own app before it pairs or signs in (`home/storeApps.ts`), and what is kept of
// one that went on without it. The screen itself is `app-offer-browser.test.mjs`'s.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { OFFER_DECLINED_KEY, STORE_APPS, declineOffer, isOfferDeclined, storeAppFor } = await load("home/storeApps");

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 17; Pixel 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
const UA = {
  "an iPad": "Mozilla/5.0 (iPad; CPU OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1",
  // An iPad's own default, and an iPhone asking for the desktop site.
  "a Mac, or an iPad that says it is one": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Safari/605.1.15",
  Windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  "an Android tablet": "Mozilla/5.0 (Linux; Android 17; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  "an Android phone, Google Play having no Pill yet": ANDROID,
};
const AT = { kind: "web", origin: "https://app.pill.link", ua: IPHONE, standalone: false, timeZone: "Asia/Dubai" };

test("an iPhone's browser at app.pill.link is offered the App Store's Pill", () => {
  const app = storeAppFor(AT);
  assert.equal(app, STORE_APPS.ios);
  assert.deepEqual([app.device, app.store, app.href], ["iPhone", "App Store", "https://apps.apple.com/app/id6851017535"]);
  // Another browser on an iPhone is on an iPhone.
  assert.equal(storeAppFor({ ...AT, ua: IPHONE.replace("Version/27.1", "CriOS/159.0.0.0") }), STORE_APPS.ios);
});

test("no other device is", () => {
  for (const [what, ua] of Object.entries(UA)) assert.equal(storeAppFor({ ...AT, ua }), null, what);
});

test("nor Pill where it is installed already, nor any other address", () => {
  assert.equal(storeAppFor({ ...AT, standalone: true }), null, "opened from the Home Screen");
  for (const kind of ["ios", "android", "desktop"]) assert.equal(storeAppFor({ ...AT, kind }), null, kind);
  for (const origin of ["https://pill.link", "https://secrets.pill.link", "http://app.pill.link", "https://app.pill.link:8443", "https://app.pill.link.example.com", "https://hub.tail", "http://192.168.1.20:7420", "http://127.0.0.1:7420", "capacitor://localhost", "null"])
    assert.equal(storeAppFor({ ...AT, origin }), null, origin);
});

test("a hub's own page and the apps are never asked about the device", () => {
  const read = [];
  const at = (over) => storeAppFor({ ...AT, ...over, get standalone() { return read.push("standalone"), false; }, get timeZone() { return read.push("timeZone"), "Asia/Dubai"; } });
  assert.equal(at({ kind: "ios" }), null);
  assert.equal(at({ origin: "https://hub.tail" }), null);
  assert.deepEqual(read, []);
  // Nor is a computer's time zone, there being no store to look for.
  assert.equal(at({ ua: UA.Windows }), null);
  assert.deepEqual(read, ["standalone"]);
  assert.equal(at({}), STORE_APPS.ios);
  assert.deepEqual(read, ["standalone", "standalone", "timeZone"]);
});

test("nor where the store has no Pill", () => {
  // Monaco and France's overseas departments have no App Store of their own: an iPhone there is taken to be on France's.
  assert.deepEqual(STORE_APPS.ios.offIn, ["Europe/Paris", "Europe/Monaco", "America/Martinique", "America/Guadeloupe", "America/Cayenne", "Indian/Reunion", "Indian/Mayotte", "Asia/Shanghai", "Asia/Urumqi"]);
  // Each as an engine says it of a device set there: one it folds into another zone would never match.
  for (const timeZone of STORE_APPS.ios.offIn) assert.equal(new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone, timeZone);
  for (const timeZone of STORE_APPS.ios.offIn) assert.equal(storeAppFor({ ...AT, timeZone }), null, timeZone);
  for (const timeZone of ["Asia/Hong_Kong", "Asia/Taipei", "Europe/London", "UTC", ""]) assert.equal(storeAppFor({ ...AT, timeZone }), STORE_APPS.ios, timeZone || "none said");
});

test("an Android phone is offered Google Play's once its listing is up, and a tablet still is not", () => {
  const { live } = STORE_APPS.android;
  try {
    STORE_APPS.android.live = true;
    assert.equal(storeAppFor({ ...AT, ua: ANDROID }), STORE_APPS.android);
    assert.equal(storeAppFor({ ...AT, ua: UA["an Android tablet"] }), null);
  } finally {
    STORE_APPS.android.live = live;
  }
});

test("a store's address is its listing alone: nothing in it says who sent the person", () => {
  assert.equal(new URL(STORE_APPS.ios.href).search, "");
  assert.equal(new URL(STORE_APPS.android.href).search, "?id=dev.pill.app");
});

test("going on without it is kept, and a browser that keeps nothing is no error", () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stand = (value) => Object.defineProperty(globalThis, "localStorage", { configurable: true, ...value });
  try {
    const kept = new Map();
    stand({ value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } });
    assert.equal(isOfferDeclined(), false);
    declineOffer();
    assert.deepEqual([...kept], [[OFFER_DECLINED_KEY, "browser"]]);
    assert.equal(isOfferDeclined(), true);
    stand({ get: () => { throw new Error("SecurityError"); } });
    assert.equal(isOfferDeclined(), false);
    declineOffer();
  } finally {
    if (was) Object.defineProperty(globalThis, "localStorage", was);
    else delete globalThis.localStorage;
  }
});
