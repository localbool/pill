// AppDrop Slice 2 / NI-P2, the release deliverable's pure rules and wiring (waves/active #35694): the snapshot read
// fail-closed (the one link ever drawn is `https://appdrop.app/d/<id>`, rebuilt from the drop's id; an icon that is not a
// bounded PNG is dropped alone), the card's words (no mid-dot anywhere), where it offers its install, when Tailscale is
// connected, Compare's ledger, and the wiring across the thread, the surface, Inbox and the held-bytes types. No page:
// the browser test (appdrop-release-browser.test.mjs) and the contact sheet (appdrop-release-shots.mjs) draw it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const LAB = resolve(HERE, "fixtures/appdrop-release-lab");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"), { tr: "" });
/** A file's source without its comments. */
const code = (rel) => source(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const fixture = (name) => JSON.parse(readFileSync(resolve(LAB, `${name}.json`), "utf8"));

const R = await load("deliverables/release/releaseTypes");
const T = await load("deliverables/release/tailscaleDetect", { "../../sync": "const status = () => null; const useRows = () => () => [];" });
const P = await load("thread/deliverablePlacement");
const F = await load("deliverables/fileTypes");

const IOS = fixture("ios-r2");

describe("the snapshot, read fail-closed", () => {
  test("a whole AppDrop build reads as itself, its link rebuilt from its id", () => {
    const r = R.parseReleasePayload(IOS);
    assert.ok(r);
    assert.equal(r.kind, "app_build");
    assert.equal(r.share_url, "https://appdrop.app/d/k7Qm2xLp9a");
    assert.equal(r.platform, "ios");
    assert.equal(r.revision, 2);
    assert.equal(r.updated, true);
    assert.equal(r.version, "42");
    assert.equal(r.short_version, "1.4");
    assert.equal(r.size_bytes, 15_520_412);
    assert.ok(r.icon_png_base64?.startsWith("iVBORw0KGgo"));
    assert.equal(r.warnings.length, 1);
    // Text, bytes and an object read alike.
    assert.deepEqual(R.parseReleasePayload(JSON.stringify(IOS)), r);
    assert.deepEqual(R.parseReleasePayload(new TextEncoder().encode(JSON.stringify(IOS))), r);
  });

  test("a share link that is not exactly the drop's is no card: manage, claim, fragment, query, scheme, host, another id", () => {
    for (const url of [
      "https://appdrop.app/d/k7Qm2xLp9a/manage#mk_secret",
      "https://appdrop.app/claim#id=k7Qm2xLp9a&key=x",
      "https://appdrop.app/d/k7Qm2xLp9a#frag",
      "https://appdrop.app/d/k7Qm2xLp9a?x=1",
      "javascript:alert(1)",
      "http://appdrop.app/d/k7Qm2xLp9a",
      "https://appdrop.app.evil.example/d/k7Qm2xLp9a",
      "https://evil.example/d/k7Qm2xLp9a",
      "https://appdrop.app/d/zzzzz99999",
      "",
      null,
    ]) {
      assert.equal(R.parseReleasePayload({ ...IOS, share_url: url }), null, String(url));
    }
    assert.equal(R.parseReleasePayload(fixture("bad-share")), null, "the lab's manage link");
    assert.equal(R.parseReleasePayload({ ...IOS, drop_id: "../x" }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, drop_id: "abc" }), null, "too short to be a drop's id");
  });

  test("only schema 1, an AppDrop app build, with a name, platform, version and revision", () => {
    assert.equal(R.parseReleasePayload({ ...IOS, schema: 2 }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, kind: "web_deploy" }), null, "NI-W1 brings its own reading");
    assert.equal(R.parseReleasePayload({ ...IOS, provider: "testflight" }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, platform: "windows" }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, name: "  " }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, revision: 0 }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, revision: 1.5 }), null);
    assert.equal(R.parseReleasePayload({ ...IOS, version: null }), null);
    for (const raw of ["not json", "[]", "null", 7, null, undefined, new Uint8Array([0xff, 0xfe])]) assert.equal(R.parseReleasePayload(raw), null, String(raw));
  });

  test("an icon that is not a bounded PNG is dropped alone; the card stays", () => {
    for (const icon of ["/9j/4AAQSkZJRgABAQ==", "iVBORw0KGgo<script>", "iVBORw0KGgoA", 42, `iVBORw0KGgo${"A".repeat(R.ICON_B64_MOST)}=`]) {
      const r = R.parseReleasePayload({ ...IOS, icon_png_base64: icon });
      assert.ok(r, String(icon).slice(0, 20));
      assert.equal(r.icon_png_base64, null);
    }
    assert.equal(R.checkedIcon(IOS.icon_png_base64), IOS.icon_png_base64);
  });

  test("the optional parts are bounded, a kind it does not know is kept to show, and null stays null", () => {
    const r = R.parseReleasePayload({ ...IOS, artifact_type: "macos-zip", label: "x".repeat(200), warnings: [...Array(12)].map((_, i) => `w${i}\u0007`), short_version: null, build: "watchos", size_bytes: -1 });
    assert.equal(r.artifact_type, "macos-zip");
    assert.equal([...r.label].length, 60);
    assert.equal(r.warnings.length, 8);
    assert.ok(r.warnings.every((w) => !/[\u0000-\u001f]/.test(w)));
    assert.equal(r.short_version, null);
    assert.equal(r.build, null);
    assert.equal(r.size_bytes, null);
    assert.equal(R.parseReleasePayload({ ...IOS, artifact_type: "<b>" }).artifact_type, "");
    assert.equal(R.parseReleasePayload({ ...IOS, updated: undefined, revision: 3 }).updated, true);
    assert.equal(R.parseReleasePayload({ ...IOS, version: 42 }).version, "42");
  });

  test("the media type and a deliverable or pin carrying it", () => {
    assert.equal(R.RELEASE_MEDIA_TYPE, "application/vnd.pill.release+json");
    assert.ok(R.isReleaseMediaType("Application/Vnd.Pill.Release+JSON; charset=utf-8"));
    assert.ok(!R.isReleaseMediaType("application/json"));
    assert.ok(R.isReleaseDeliverable({ media_type: R.RELEASE_MEDIA_TYPE }));
    assert.ok(!R.isReleaseDeliverable(null) && !R.isReleaseDeliverable({ media_type: "application/pdf" }));
  });
});

describe("an Apple Vision Pro build (AppDrop's platform ios, build visionos)", () => {
  const vision = R.parseReleasePayload(fixture("visionos-r1"));

  test("it reads as itself on the iPhone app's own link, and its chip says visionOS, never iOS", () => {
    assert.ok(vision);
    assert.equal(vision.platform, "ios");
    assert.equal(vision.build, "visionos");
    assert.equal(vision.share_url, "https://appdrop.app/d/k7Qm2xLp9a", "the iPhone build's link");
    assert.ok(R.isVisionBuild(vision));
    assert.ok(!R.isVisionBuild(R.parseReleasePayload(IOS)) && !R.isVisionBuild({ build: "macos" }));
    assert.equal(R.releasePlatformLabel(vision), "visionOS");
    assert.deepEqual(["ios", "android", "macos"].map((platform) => R.releasePlatformLabel({ platform, build: null })), ["iOS", "Android", "macOS"]);
    assert.equal(R.releasePlatformLabel({ platform: "macos", build: "macos" }), "macOS");
  });

  test("its hint is Apple Vision Pro's, never iPhone's; other builds keep their platform's", () => {
    assert.equal(R.releaseHint(vision), "Open the link in Safari on Apple Vision Pro");
    assert.ok(!/iphone|tailscale|scan/i.test(R.releaseHint(vision)));
    assert.equal(R.releaseHint({ platform: "ios", build: null }), "");
    assert.equal(R.releaseHint({ platform: "android", build: null }), "Tap to download & install");
    assert.equal(R.releaseHint({ platform: "macos", build: "macos" }), "Download & open on Mac");
  });

  test("it is never offered to install on a phone or tablet, the iOS app's included", () => {
    for (const platformKind of ["ios", "android", "web", "desktop"]) {
      for (const webOs of ["ios", "android", null]) assert.ok(!R.installsHere("ios", { platformKind, surface: "mobile", webOs, build: "visionos" }), `${platformKind}/${webOs}`);
    }
    assert.ok(R.installsHere("ios", { platformKind: "ios", surface: "mobile", build: null }), "an iPhone build still is");
  });

  test("the card draws its chip, hint and data-build from the build, and keeps iPhone's setup and relay for iPhone builds", () => {
    const card = code("deliverables/release/AppBuildCard.tsx");
    assert.match(card, /releasePlatformLabel\(r\(\)\)/);
    assert.match(card, /releaseHint\(r\(\)\)/);
    assert.match(card, /data-build=\{r\(\)\.build \?\? undefined\}/);
    assert.match(card, /r\(\)\.platform === "ios" && !isVisionBuild\(r\(\)\)/);
    assert.match(card, /build: r\(\)\.build/, "installsHere is told the build");
    assert.match(source("deliverables/release/release-card.css"), /\.rbc\[data-build=visionos\] \.rlc-get\{grid-template-columns:minmax\(0,1fr\)\}/, "no empty code column");
  });

  test("the card is one surface: a quiet head, the name with its one pill, facts split by hairlines, the link one bar", () => {
    const css = source("deliverables/release/release-card.css");
    assert.match(css, /\.dlc\[data-release=true\]>\.dlc-crop\.dlc-live\{margin:0;border-radius:0\}/, "never a page inset in a frame");
    assert.match(css, /\.dlc\[data-release=true\] \.dlc-crop\.dlc-live :is\(\.dlv,\.dlv-canvas,\.dlv-state\)\{border-radius:0;background:transparent\}/, "the view paints nothing of its own");
    assert.match(css, /\.dlc\[data-release=true\]>\.dlc-head>\.dlc-name\{color:var\(--u-text-2\);font:var\(--u-t-small\)/, "the head says what the card is, quietly");
    assert.match(css, /\.rlc-chips>\.rlc-chip\+\.rlc-chip::before\{content:"";/, "facts split by a drawn hairline, never a character");
    assert.match(css, /\.rlc-acts\{[^}]*container-type:inline-size/);
    assert.match(css, /@container \(min-width:480px\)\{\s*\.rlc-link\{display:flex/);
    // The phone's stack only where the link has no room for one bar: a phone on its side keeps the bar.
    assert.match(css, /@container \(max-width:479\.98px\)\{\s*\.rbc\[data-phone\] \.rlc-btns\{display:grid/);
    assert.ok(!/(^|\n)\.rbc\[data-phone\] \.rlc-btns\{/.test(css), "no stack for a phone outside the container query");
    assert.match(css, /\.rlc-chips\{display:flex;flex-wrap:nowrap;[^}]*overflow:hidden/, "the facts on one line");
    assert.match(css, /\.rlc-chips>\.rlc-chip\.is-label\{flex:0 1 auto;min-width:0\}/, "the label gives way");
    assert.ok(!/data-qr/.test(code("deliverables/release/AppBuildCard.tsx")), "no attribute nothing reads");
    const card = code("deliverables/release/AppBuildCard.tsx");
    assert.match(card, /<div class="rlc-id-top">\s*<p class="rlc-name" dir="auto">\{r\(\)\.name\}<\/p>\s*<span class="rlc-chip is-badge">/, "the pill on the name's row");
    assert.match(card, /<div class="rlc-link">\s*<p class="rlc-url">/);
  });

  test("the pill shape: tone steps and capsules, no rule or ring, the code's plate off whatever it stands on", () => {
    const css = source("deliverables/release/release-card.css").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/border(?:-top|-bottom)?:1px/.test(css), "no hairline splits the card's parts");
    assert.deepEqual(css.match(/[^}]*\{[^}]*box-shadow:[^}]*\}/g)?.map((r) => r.split("{")[0].trim()), [".rlc-icon:has(>img)::after"], "one ring: a real icon's own edge");
    assert.match(css, /\.dlc\[data-release=true\]\{[^}]*border-radius:var\(--u-r-window,16px\);background:var\(--u-panel\)\}/, "a thread's card is a soft panel in the app, not only in the lab");
    assert.ok(!/class="ue-card dlc"[^>]*style=/.test(readFileSync(new URL("./fixtures/appdrop-release-lab/main.tsx", import.meta.url), "utf8")), "the lab gives the card no surface of its own");
    for (const c of ["rlc-more", "rlc-warn", "rlc-delta"]) assert.match(css, new RegExp(`\\.${c}\\{[^}]*border-radius:var\\(--u-r-panel,12px\\);background:var\\(--_rlc-well\\)`), `${c} is a soft well`);
    assert.match(css, /\.rlc-link\{display:flex;[^}]*border-radius:var\(--u-r-pill\)/, "the link's bar is a capsule, as its buttons are");
    // A capsule's padding is logical, so under [dir=rtl] its words keep the wide end and its button the round one.
    assert.match(css, /\.rlc-cmd\{[^}]*padding-block:4px;padding-inline:14px 4px;[^}]*border-radius:var\(--u-r-pill\)/, "the relay's command is a capsule padded by its writing direction");
    // The words' box is their own width: one that grew would leave them to the screen's `text-align`, over by Copy right to left.
    assert.match(css, /\.rlc-cmd\{[^}]*justify-content:space-between/, "the command and Copy at the capsule's two ends");
    const command = css.match(/\.rlc-cmd>code\{[^}]*\}/)?.[0] ?? "";
    assert.ok(/direction:ltr/.test(command) && !/flex:|flex-grow:|width:100%|text-align:/.test(command), "a command reads left to right in a box no wider than its words");
    for (const c of ["rlc-cmd", "rlc-url", "rlc-link"]) for (const rule of css.match(new RegExp(`\\.${c}\\{[^}]*\\}`, "g")) ?? []) assert.ok(!/padding:(?:[^\s;}]+ ){3}[^\s;}]+/.test(rule) && !/padding-(?:left|right):/.test(rule), `${c}: no physical side padding in a capsule`);
    // The plate is Paper's ground, so on that ground it takes the next step.
    assert.match(css, /html\[data-mode="paper"\] \.rba:not\(\[data-placement=inline\]\) \.rlc-qr rect,[^{]*\{fill:var\(--u-paper-2\)\}/);
  });
});

describe("the card's words", () => {
  const r = R.parseReleasePayload(IOS);

  test("platform, version, size and which build of the link, never a mid-dot", () => {
    assert.deepEqual(["ios", "android", "macos"].map(R.platformLabel), ["iOS", "Android", "macOS"]);
    assert.equal(R.versionSummary(r), "1.4 (42)");
    assert.equal(R.versionSummary({ version: "7", short_version: "7" }), "7");
    assert.equal(R.versionSummary({ version: "7", short_version: null }), "Build 7");
    assert.equal(R.updateBadgeLabel(1), "Build #1");
    assert.equal(R.updateBadgeLabel(2), "Update #2");
    assert.deepEqual([812, 1536, 262_144, 15_520_412, 48_201_993, null].map(R.formatBuildSize), ["812 B", "1.5 KB", "256 KB", "15 MB", "46 MB", ""]);
    assert.equal(R.artifactLabel("ipa"), ".ipa");
    assert.equal(R.sizeDelta(14_892_031, 15_520_412), "+614 KB");
    assert.equal(R.sizeDelta(15_520_412, 14_892_031), "\u2212614 KB");
    assert.equal(R.sizeDelta(5, 5), "No change");
    assert.equal(R.sizeDelta(null, 5), "");
    assert.equal(R.platformHint("android"), "Tap to download & install");
    assert.equal(R.platformHint("macos"), "Download & open on Mac");
    assert.equal(R.platformHint("ios"), "");
  });

  test("iPhone's one-time setup says the three steps, and the relay its command", () => {
    const card = code("deliverables/release/AppBuildCard.tsx");
    assert.match(card, /<More title="First time on iPhone\? \(1-time setup\)"/);
    assert.equal(R.iosSetupSteps().length, 3);
    const all = R.iosSetupSteps().map((s) => `${s.text}${s.strong ?? ""}${s.after ?? ""} ${s.note ?? ""}`).join("\n");
    for (const word of ["Safari", "Tuft", "Apple ID", "7 days", "about a year", "Pill never sees your Apple ID", "Developer Mode", "1 tap"]) assert.ok(all.includes(word), word);
    assert.match(card, /<More title="Install over Tailscale relay"/);
    assert.equal(R.RELAY_COMMAND, "npx appdrop relay");
    assert.equal(R.RELAY_RELINK_COMMAND, "npx appdrop relay --relink");
    assert.equal(R.relaySteps().length, 3);
  });

  test("the relay says what AppDrop documents, and the setup's Apple ID note says what a free one does", () => {
    const card = code("deliverables/release/AppBuildCard.tsx");
    assert.ok(card.includes("iOS runs one VPN at a time, so with Tailscale on, a relay on a computer in your tailnet stands in for AppDrop's."));
    assert.deepEqual(R.relaySteps(), [
      "Run the command on a computer in your tailnet.",
      "Scan the QR code it shows with your iPhone, then tap Allow in the browser you set up AppDrop in.",
      "Keep it running: installs and updates go through it.",
    ]);
    assert.equal(`${R.relayRelink().before}${R.RELAY_RELINK_COMMAND}${R.relayRelink().after}`, "For a different iPhone, run npx appdrop relay --relink.");
    assert.equal(R.iosSetupSteps()[1].note, "With a free Apple ID, apps renew every 7 days on their own; a paid Apple Developer account lasts about a year. Pill never sees your Apple ID.");
    assert.match(card, /\{relayRelink\(\)\.before\}\s*<code>\{RELAY_RELINK_COMMAND\}<\/code>\s*\{relayRelink\(\)\.after\}/);
    for (const old of ["Tuft pairs through a relay", "After pairing a new iPhone", "The relay carries the pairing"]) assert.ok(!source("deliverables/release/releaseTypes.ts").includes(old) && !card.includes(old), old);
  });

  test("Compare's ledger: Version, Size with its change, Revision, Label, Warnings; what moved marked", () => {
    const before = R.parseReleasePayload(fixture("ios-r1"));
    const rows = R.releaseDeltas(before, r);
    assert.deepEqual(rows.map((d) => d.label), ["Version", "Size", "Revision", "Label", "Warnings"]);
    assert.deepEqual(rows.map((d) => d.changed), [true, true, true, true, true]);
    assert.deepEqual(rows.map((d) => [d.before, d.after]), [["1.4 (41)", "1.4 (42)"], ["14 MB", "15 MB"], ["Build #1", "Update #2"], ["main", "release/1.4"], ["None", "1 warning"]]);
    assert.equal(rows[1].delta, "+614 KB");
    assert.ok(R.releaseDeltas(r, r).every((d) => !d.changed));
  });

  test("no mid-dot, status dot or orange anywhere in the release files", () => {
    const dir = resolve(SRC, "deliverables/release");
    for (const f of readdirSync(dir)) {
      const t = readFileSync(resolve(dir, f), "utf8");
      assert.ok(!t.includes("\u00b7"), `${f}: a mid-dot`);
      assert.ok(!/orange|#(?:ff8c00|ffa500|ff7a00|f97316|fb923c|ea580c)\b/i.test(t), `${f}: orange`);
    }
    for (const f of ["ios-r1", "ios-r2", "android-r1", "macos-r3", "visionos-r1"]) assert.ok(!JSON.stringify(fixture(f)).includes("\u00b7"));
  });
});

describe("where it installs, and Tailscale", () => {
  test("the iOS or Android app, a phone's window or a finger install in hand; a desk scans", () => {
    assert.equal(R.installSurfaceOf({ platformKind: "ios", phone: false, coarse: false }), "mobile");
    assert.equal(R.installSurfaceOf({ platformKind: "android", phone: false, coarse: false }), "mobile");
    assert.equal(R.installSurfaceOf({ platformKind: "web", phone: true, coarse: false }), "mobile");
    assert.equal(R.installSurfaceOf({ platformKind: "web", phone: false, coarse: true }), "mobile", "an iPad's PWA");
    assert.equal(R.installSurfaceOf({ platformKind: "web", phone: false, coarse: false }), "desktop");
    assert.equal(R.installSurfaceOf({ platformKind: "desktop", phone: false, coarse: false }), "desktop");
    assert.ok(R.installsHere("ios", { platformKind: "ios", surface: "mobile" }));
    assert.ok(!R.installsHere("android", { platformKind: "ios", surface: "mobile" }), "an Android build on the iOS app");
    assert.ok(!R.installsHere("macos", { platformKind: "web", surface: "mobile" }));
    assert.ok(R.installsHere("android", { platformKind: "web", surface: "mobile" }));
    assert.ok(!R.installsHere("ios", { platformKind: "web", surface: "desktop" }));
  });

  test("in a browser, its own system known: a build for the other one is not offered; unknown keeps the offer", () => {
    const on = (platform, webOs) => R.installsHere(platform, { platformKind: "web", surface: "mobile", webOs });
    assert.ok(on("ios", "ios") && on("android", "android"));
    assert.ok(!on("ios", "android") && !on("android", "ios"));
    assert.ok(on("ios", null) && on("android", null) && on("ios", undefined), "unknown keeps true");
    assert.ok(!on("macos", "ios"));
    // The apps' own say stands over a browser's.
    assert.ok(R.installsHere("ios", { platformKind: "ios", surface: "mobile", webOs: "android" }));
    const ua = (userAgent, maxTouchPoints = 0) => R.webOsOf({ userAgent, maxTouchPoints });
    assert.equal(ua("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15"), "ios");
    assert.equal(ua("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "ios");
    assert.equal(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.2 Safari/605.1.15", 5), "ios", "an iPad's Safari says Mac, with touch");
    assert.equal(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 0), null, "a Mac");
    assert.equal(ua("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36"), "android");
    assert.equal(ua("Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/131.0"), null);
    assert.equal(R.webOsOf(null), null);
    const a = code("deliverables/release/ReleaseAdapter.tsx");
    assert.match(a, /const webOs = platformKind === "web" && typeof navigator !== "undefined" \? webOsOf\(navigator\) : null;/);
    assert.match(a, /webOs=\{device\(\)\.webOs\}/);
  });

  test("Tailscale connected: the hub's connection, an integration that is on, or the line on the tailnet", () => {
    const f = T.tailscaleConnectedFrom;
    assert.equal(f({}), false);
    assert.equal(f({ connection: { tailscale: { found: "hub.tail1234.ts.net" } } }), true);
    assert.equal(f({ connection: { tailscale: { setup: "tailscale serve --bg 4747" } } }), true);
    assert.equal(f({ connection: { tailscale: { found: "hub.ts.net", on: false } } }), false, "turned off in Settings");
    assert.equal(f({ connection: { tailscale: { found: "" } } }), false);
    assert.equal(f({ integrations: [{ integration_id: "tailscale", enabled: true }] }), true);
    assert.equal(f({ integrations: [{ integration_id: "tailscale", enabled: false }] }), false);
    assert.equal(f({ integrations: [{ integration_id: "appdrop", enabled: true }] }), false);
    assert.equal(f({ activeRouteKind: "tailscale" }), true);
    assert.equal(f({ activeRouteKind: "custom", routes: [{ kind: "custom", url: "wss://hub.tail1234.ts.net/ws" }] }), true);
    assert.equal(f({ activeRouteKind: "custom", routes: [{ kind: "custom", url: "wss://hub.example.com/ws" }] }), false);
    assert.equal(f({ activeRouteKind: "relay", routes: [] }), false);
    for (const host of ["hub.tail", "hub.tail1234.ts.net", "100.101.2.3", "fd7a:115c:a1e0::1"]) assert.equal(f({ pageHost: host }), true, host);
    for (const host of ["app.pill.link", "100.200.1.1", "localhost", "", null]) assert.equal(f({ pageHost: host }), false, String(host));
  });
});

describe("the wiring", () => {
  test("AppDrop's publish anchors its card to the turn that published, by tool id or label", () => {
    const w = (toolId, text) => P.writesDeliverable({ kind: "action", toolId, text });
    assert.ok(w("integration_appdrop_publish"));
    assert.ok(w("mcp__pill__integration_appdrop_publish"));
    assert.ok(!w("integration_appdrop_drops") && !w("integration_appdrop_crashes"));
    assert.ok(w(undefined, "Published an app with AppDrop"));
    assert.ok(w("mcp__pill__deliverable_register"), "the others still");
  });

  test("a release's held bytes keep their type (HELD_SAFE)", () => {
    assert.equal(F.heldType("application/vnd.pill.release+json"), "application/vnd.pill.release+json");
    assert.equal(F.heldType("", { type: "application/vnd.pill.release+json" }), "application/vnd.pill.release+json");
  });

  test("the adapter is registered after the built-ins (asked first), views, annotates whole and compares, never edits", () => {
    const boot = code("deliverables/boot.ts");
    assert.match(boot, /registerDeliverableAdapters\(\.\.\.BUILTIN_MEDIA_ADAPTERS\);\s*registerDeliverableAdapters\(releaseAdapter\);/);
    const a = code("deliverables/release/ReleaseAdapter.tsx");
    assert.match(a, /capabilities: \(\) => \(\{ view: true, annotate: true, edit: false, search: false, outline: false, compare: true, selectors: \["whole"\] \}\)/);
    assert.match(a, /canHandle: \(mime\) => isReleaseMediaType\(mime\)/);
    assert.match(a, /useBytes\(url, RELEASE_MOST\)/, "held bytes, a stream, a relay or a shell's file, read alike");
  });

  test("the surface draws a release with its own adapter and whole chrome, never a cloud document's bar or status read", () => {
    const v = code("deliverables/DeliverableView.tsx");
    assert.match(v, /const isProvider = createMemo\(\(\) => isDeliverable\(\) && record\(\)\?\.source\.kind === "provider" && !isReleaseDeliverable\(record\(\)\)\);/);
    assert.match(v, /detail\.deliverable\.source\.kind === "provider" && !isReleaseDeliverable\(detail\.deliverable\) && !card/);
    assert.match(v, /if \(!r \|\| r\.source\.kind !== "provider" \|\| !isProvider\(\)\) return null;/);
  });

  test("a thread's card and a notice's card are live for a release: no inert, no crop that opens, no name twice", () => {
    for (const rel of ["thread/DeliverableCard.tsx", "asks/NoticeView.tsx"]) {
      const c = code(rel);
      assert.match(c, /class=\{\["dlc-crop", \{ "dlc-live": release\(\) \}\]\} aria-hidden=\{release\(\) \? undefined : "true"\}/, rel);
      assert.match(c, /<div class="dlc-crop-in" inert=\{!release\(\)\}>/, rel);
    }
    const card = code("thread/DeliverableCard.tsx");
    assert.match(card, /fallback=\{<span class="dlc-name">\{releaseCardWord\(props\.deliverable\)\}<\/span>\}/);
    assert.match(card, /export const RELEASE_CARD_WORD = "App build";/);
    assert.match(code("asks/NoticeView.tsx"), /\{release\(\) \? releaseCardWord\(loaded\(\)\?\.deliverable \?\? \{\}\) : p\(\)\.name\}/);
  });

  test("a release offers no Download, no Upload revised file and no raw Open in its provider, in View and Surface alike", () => {
    const v = code("deliverables/DeliverableView.tsx");
    assert.match(v, /const isRelease = createMemo\(\(\) => isDeliverable\(\) && isReleaseDeliverable\(record\(\)\)\);/);
    assert.match(v, /onDownload=\{isRelease\(\) \? undefined : download\}/);
    assert.match(v, /onUploadRevision=\{sink\(\) && !isProvider\(\) && !isRelease\(\) \? uploadRevision : undefined\}/);
    const s = code("deliverables/DeliverableSurface.tsx");
    assert.match(s, /const release = \(\) => isReleaseDeliverable\(props\.deliverable\);/);
    assert.match(s, /const provider = \(\) => \(props\.deliverable\.source\.kind === "provider" && !release\(\) && isSafeProviderUrl/);
    assert.match(s, /const offersDownload = \(\) => !release\(\) && \(!!props\.onDownload \|\| isSafeFileUrl\(props\.fileUrl\)\);/);
    assert.match(s, /const offersUpload = \(\) => !!props\.onUploadRevision && !release\(\) && /);
  });

  test("P2-2: a build no longer the file's head keeps its own card and says the live link installs the newest", () => {
    // Thread A's card on its Build #1 while the head is B's Update #2.
    assert.deepEqual(R.liveLinkOf({ head_revision: "rev_2", revision_count: 2 }, { id: "rev_1" }, 1), { superseded: true, latest: 2 });
    // The head moved, but its revision is no later than this build's own: the cue names no number.
    assert.deepEqual(R.liveLinkOf({ head_revision: "rev_3", revision_count: 3 }, { id: "rev_1" }, 3), { superseded: true, latest: null });
    // On the head (thread B, the Side Panel), an older hub with no head, or no revision read yet: no cue.
    assert.deepEqual(R.liveLinkOf({ head_revision: "rev_2", revision_count: 2 }, { id: "rev_2" }, 2), { superseded: false, latest: null });
    assert.deepEqual(R.liveLinkOf({ revision_count: 2 }, { id: "rev_1" }, 1), { superseded: false, latest: null });
    assert.deepEqual(R.liveLinkOf({ head_revision: "rev_2", revision_count: 2 }, null, 1), { superseded: false, latest: null });
    const view = code("deliverables/release/ReleaseAdapter.tsx");
    assert.match(view, /const liveLink = \(rev: number\) => liveLinkOf\(props\.deliverable, props\.revision, rev\);/);
    assert.match(view, /supersededByHead=\{liveLink\(release\(\)\.revision\)\.superseded\}\s*latestRevision=\{liveLink\(release\(\)\.revision\)\.latest\}/);
    // In the install zone, right above the link: two facts split by the card's hairline, never a sentence or a banner.
    const card = code("deliverables/release/AppBuildCard.tsx");
    const install = card.slice(card.indexOf("function Install("), card.indexOf('<div class="rlc-link">'));
    assert.match(install, /<Show when=\{qrAtOnce\(\) \|\| hint\(\) \|\| props\.supersededByHead\}>/);
    assert.match(
      install,
      /<Show when=\{props\.supersededByHead\}>\s*<ul\s+class="rlc-chips"\s+data-superseded="true"\s+aria-label=\{`Live link installs \$\{props\.latestRevision \? updateBadgeLabel\(props\.latestRevision\) : "a newer build"\}`\}\s*>\s*<li class="rlc-chip">Live link<\/li>\s*<li class="rlc-chip">\{props\.latestRevision \? updateBadgeLabel\(props\.latestRevision\) : "Newer build"\}<\/li>\s*<\/ul>\s*<\/Show>\s*<\/div>\s*<\/Show>\s*$/,
    );
  });

  test("m-C: the superseded cue's chips carry one spoken label; the visible text stays two chips", () => {
    const card = code("deliverables/release/AppBuildCard.tsx");
    const ul = card.slice(card.indexOf('data-superseded="true"'), card.indexOf("</ul>", card.indexOf('data-superseded="true"')));
    assert.match(ul, /aria-label=\{`Live link installs \$\{props\.latestRevision \? updateBadgeLabel\(props\.latestRevision\) : "a newer build"\}`\}/);
    assert.equal((ul.match(/<li class="rlc-chip">/g) || []).length, 2, "two chips, no sentence on screen");
    // What the label says for each case.
    const label = (n) => `Live link installs ${n ? R.updateBadgeLabel(n) : "a newer build"}`;
    assert.equal(label(2), "Live link installs Update #2");
    assert.equal(label(null), "Live link installs a newer build");
  });

  test("m-B: each of updateBadgeLabel and liveLinkOf has its own one JSDoc", () => {
    const src = source("deliverables/release/releaseTypes.ts");
    assert.match(src, /\/\*\* `Build #1` for a link's first build, `Update #N` for each later one\. \*\/\nexport function updateBadgeLabel\(/);
    assert.match(src, /\*\/\nexport function liveLinkOf\(/);
    assert.ok(!/\*\/\s*\/\*\*\s*\n\s*\* A release shown/.test(src), "never two doc comments stacked above liveLinkOf");
  });

  test("a thread's live card shows the head it names and holds a floor while it opens", () => {
    const card = code("thread/DeliverableCard.tsx");
    assert.match(card, /placement="inline"\s+rev=\{inlineRev\(props\.deliverable, release\(\), cropRev\(\)\)\}\s+refreshKey=\{cropRefresh\(\)\}/);
    // The crop's memoized refreshKey carries the head its list names, so an open card reads again once another thread
    // publishes (P2-A), and never on a sibling's notice that moves nothing.
    assert.match(card, /\|\$\{props\.deliverable\.head_revision \?\? ""\}\|\$\{props\.deliverable\.revision_count \?\? ""\}`,/);
    const view = code("deliverables/DeliverableView.tsx");
    assert.match(view, /const refreshWanted = createMemo\(\(\) => \(props\.refreshKey == null \? "" : String\(props\.refreshKey\)\)\);\s*createEffect\(refreshWanted, \(\) => void readAll\(\), \{ defer: true \}\);/);
    // The head a release names, unless the thread's own build is pinned (another thread published after it).
    assert.match(card, /if \(pin\) return pin\.id;\s*return release \? \(d\.head_revision \?\? null\) : proposed;/);
    const css = source("deliverables/release/release-card.css");
    assert.match(css, /\.dlc \.dlc-crop\.dlc-live \.dlv-state\{min-height:200px\}/);
    assert.ok(!css.includes(".dlc-kind"), "no rule for a class nothing draws");
  });

  test("Compare's ledger is a table to a screen reader, its header row read", () => {
    const c = code("deliverables/release/AppBuildCard.tsx");
    const ledger = c.slice(c.indexOf("export function ReleaseDeltaLedger"));
    assert.match(ledger, /role="table"/);
    assert.match(ledger, /<div class="rlc-dr rlc-dh" role="row">/);
    assert.equal((ledger.match(/role="columnheader"/g) ?? []).length, 3);
    assert.match(ledger, /role="rowheader"/);
    assert.equal((ledger.match(/role="cell"/g) ?? []).length, 2);
    assert.ok(!ledger.includes("aria-hidden"), "the header row is read");
  });

  test("the card's own roots never share a class with another screen's (Roles' .rlc and .rla)", () => {
    const css = source("deliverables/release/release-card.css");
    assert.ok(!/\.rl[ac](?![-\w])/.test(css), "no bare .rlc or .rla rule");
    assert.match(code("deliverables/release/AppBuildCard.tsx"), /<div class="rbc" data-kind="release"/);
    assert.match(code("deliverables/release/ReleaseAdapter.tsx"), /<div class="rba" data-placement=\{props\.placement\}>/);
  });

  test("where it can't install here, Copy share link leads and Open link follows", () => {
    const c = code("deliverables/release/AppBuildCard.tsx");
    assert.match(c, /<CopyButton text=\{url\(\)\} label="Copy share link" class="pri" \/>\s*<LinkButton href=\{url\(\)\} label="Open link" icon="i-open" pri=\{false\} \/>/);
  });

  test("the card copies and opens only the rebuilt share link, opened with no opener or referrer", () => {
    const c = code("deliverables/release/AppBuildCard.tsx");
    assert.match(c, /const url = \(\) => r\(\)\.share_url;/);
    assert.ok(!/manage|claim/i.test(c), "no manage or claim link is ever named");
    for (const m of c.matchAll(/<a\b[^>]*>/g)) {
      assert.match(m[0], /target="_blank"/);
      assert.match(m[0], /rel="noopener noreferrer"/);
      assert.match(m[0], /draggable="false"/);
    }
    assert.match(c, /<img [^>]*draggable="false"/);
    assert.match(c, /qrSvg\(props\.url, \{ ecc: "M", quiet: 3/);
  });

  test("disclosures keep their body in an inner wrapper; the sheet sets no gap on <details> and draws no focus ring", () => {
    const c = code("deliverables/release/AppBuildCard.tsx");
    assert.match(c, /<details class="rlc-more"[^>]*>\s*<summary class="rlc-sum">[\s\S]*?<\/summary>\s*<div class="rlc-more-in">/);
    const css = source("deliverables/release/release-card.css");
    const more = /\.rlc-more\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.ok(!/\bgap\b|display:grid/.test(more), more);
    assert.ok(!/outline\s*:/.test(css) && !/:focus/.test(css), "no focus ring of its own");
    assert.match(css, /@media \(pointer:coarse\)\{\s*\.rbc \.u-btn,\.rlc-sum\{min-height:44px\}/);
    assert.match(css, /\.phn \.rbc \.u-btn/);
  });
});
