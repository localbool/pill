// The phone's heads keep clear of the status bar (the notch, the Dynamic Island) exactly once (owner report, 16 Dec 2026:
// the Home lockup and a thread's head sat under the clock in the iOS app and the home-screen app).
//
// 1. viewport.ts: iOS pans the visual viewport (`offsetTop`) while a field has the focus; the page is drawn that far
//    down (`--vv-top`, the one owner of the pan: `body`, and what is fixed over the window), so its head stays on
//    screen, and the pan is taken off once the keyboard is away (waves/active #18443).
// 2. The styles, read as source: one owner of the notch's room (the phone frame), the heads that kept it themselves
//    keep no second share; and the Android shell leaves the window's insets to Capacitor (its SystemBars listener sits
//    on the decor view, PillNativePlugin.kt), so MainActivity never sets a listener of its own there.
// 3. In a real browser against a real hub, at 390x844 with a finger and an iPhone's insets reported by the device
//    (59px top, 34px foot, `Emulation.setSafeAreaInsetsOverride`, so env() itself is what is read): Home's drawer, a
//    thread, the Inbox, Settings, Search, Queue's legacy head and the sign-in page each put their head under the inset,
//    never behind it and never a second inset lower; a thread's composer ends on the screen, above the home indicator
//    and flush with the keys once they are up; the visual viewport's pan carries the shell, the search and the sign-in
//    page. The desktop (1440x900) and the tablet (834x1194, a finger) keep no inset at all; a phone's search keeps the
//    notch's room as a border outside its scroll box, so its results never scroll up under the clock.
// 4. An iPad's status bar (24px, in the app and a Home Screen web app) and its home indicator (20px), upright
//    (834x1194) and on its side (1194x834), with a finger and with a keyboard's trackpad: the wide frame starts under
//    the bar, and each head (Home, a project, a thread, the Inbox, Settings, an ask read in full) moves down by it
//    exactly once against the same screen in a browser's tab; the
//    sidebar's foot, the composers and the pane's foot keep clear of the home indicator (and drop its room with the keys
//    up); Places' drawer, the review overlay, the system modal and the toasts clear the insets, and in a tab keep the
//    desktop's 8px, 24px, 32px and 16px. The screens that zero the pane's foot and scroll inside themselves (the Board's
//    tree, foot, "N new" pill and inspector; the Wiki's list and page; an outcome's list and its open task) end each
//    scroller the home indicator's 20px higher, and keep the desktop's own padding in a tab and with the keys up; the
//    Wiki's Docs sheet, drawn in place inside the Wiki's pane, keeps its list's 0.
// 5. A phone on its side (#24805 N5): an iPhone or an Android phone turned sideways (844x390, 851x393) has the notch,
//    the Dynamic Island or the camera's cutout on its left or right edge (`env(safe-area-inset-left/right)`, 59px each
//    side on an iPhone, one 48px side on an Android). Under a finger it is a phone (`phone()`: a finger on a screen with
//    a phone's short side, UX-01) and draws the phone's frame: Home's drawer, a thread and the dock keep both insets out,
//    every control a tap reaches between them, and in a browser's tab (no inset) nothing moves. Under a mouse the same
//    window draws the wide frame, in Ink and Paper: the frame keeps both out (`--u-safe-l` / `--u-safe-r`), so the rail,
//    the sidebar's head, the pane's end and every control a tap reaches sit between them; the column's edge
//    (`.sb-split`) stays on the column's edge, and folded, the pull strip starts past the notch and the pane past the
//    strip; a pull opens the column with its edge under the pointer. What floats over the wide frame keeps clear of the
//    insets: the review overlay's sides, the system modal's veil and the toasts' corner 16px past each side's inset, and
//    Places' drawer flush on `max(8px, --u-safe-r)`. The same screens in a browser's tab (no inset) keep their places, so
//    the desktop and the iPad (0 on both sides) are unchanged.
//
// CHROME=… node --test test/mobile-safe-area.test.mjs
//   SAFE_AREA_SHOTS=<folder> also keeps pictures of each screen at each size, Ink (dark) and Paper (light), for the
//   UI Quality Gate's visual audit, with what each measured in `notes.json`. SHOT_DEVICES (phone,tablet,desktop) takes a
//   part of the set; SHOT_JPEG=<quality> keeps JPEGs at 1x instead of PNGs at 2x, small enough to send on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const ANDROID = resolve(HERE, "../../../mobile/android/app/src/main/java/dev/pill/app/MainActivity.kt");
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A stylesheet with its comments out, so a rule is matched only where it is in force. */
const css = (path) => readFileSync(resolve(SRC, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// ------------------------------------------------------------------ 1. viewport.ts: the visual viewport's pan

test("viewport.ts: the visual viewport's pan is written as --vv-top while a field has the focus, and taken off after", async () => {
  const props = new Map();
  const root = { dataset: {}, style: { getPropertyValue: (n) => props.get(n) ?? "", setProperty: (n, v) => props.set(n, v), removeProperty: (n) => props.delete(n) } };
  root.hasAttribute = (a) => (a === "data-u-kb" && "uKb" in root.dataset) || (a === "data-u-kb-bar" && "uKbBar" in root.dataset);
  const listeners = new Map();
  const fire = (type) => (listeners.get(type) ?? []).forEach((f) => f(new Event(type)));
  const field = { matches: () => true, closest: () => null };
  const body = { matches: () => false, closest: () => null };
  const vv = { height: 844, offsetTop: 0, scale: 1, addEventListener: () => undefined, removeEventListener: () => undefined };
  const win = { innerHeight: 844, visualViewport: vv, scrollX: 0, scrollY: 0, scrollTo: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
  Object.defineProperty(root, "clientHeight", { get: () => win.innerHeight });
  const doc = { documentElement: root, body, activeElement: body, addEventListener: (t, f) => listeners.set(t, [...(listeners.get(t) ?? []), f]), querySelector: () => null, querySelectorAll: () => [], removeEventListener: () => undefined };
  const saved = { window: globalThis.window, document: globalThis.document, raf: globalThis.requestAnimationFrame };
  let frames = [];
  let stop = null;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.requestAnimationFrame = (f) => (frames.push(f), frames.length);
  const frame = () => {
    const now = frames;
    frames = [];
    for (const f of now) f(0);
  };
  try {
    const { startViewport } = await load("shell/viewport", { "./dock": "const KEYBOARD_UP_PX = 80;", "../platform": 'const getPlatform = () => ({ kind: "web" });' });
    stop = startViewport();
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "", "no pan, nothing written");

    // The keyboard comes up and iOS pans the visual viewport 120px down to show the field.
    doc.activeElement = field;
    vv.height = 480;
    vv.offsetTop = 120;
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--app-h"), "480px");
    assert.equal(root.style.getPropertyValue("--vv-top"), "120px", "the shell follows the pan");
    assert.equal(root.style.getPropertyValue("--kb"), "244px", "what the keys cover under the visible viewport");

    // The pan goes back while the keyboard stays: written off, never a negative pan.
    vv.offsetTop = 0;
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "", "no pan, no offset");
    vv.offsetTop = -3; // a rubber-band overscroll reports below 0: clamped
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "");

    // Panned all the way (iOS: the visible viewport's foot at the window's foot): nothing is covered under it, yet the
    // keys are up, so the dock still steps aside.
    vv.height = 480;
    vv.offsetTop = 364;
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "364px");
    assert.equal(root.style.getPropertyValue("--kb"), "0px", "nothing covered under the visible viewport");
    assert.ok(root.hasAttribute("data-u-kb"), "the keyboard is still said to be up");
    vv.height = 800; // a short toolbar, not the keys: under KEYBOARD_UP_PX
    vv.offsetTop = 44;
    fire("focusin");
    frame();
    assert.ok(!root.hasAttribute("data-u-kb"), "44px short of the window is no keyboard");
    vv.height = 480;

    // Panned again, then the field lets go and the keyboard slides away: everything is taken off.
    vv.offsetTop = 96;
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "96px");
    doc.activeElement = body;
    vv.height = 844;
    vv.offsetTop = 0;
    fire("focusout");
    await sleep(420);
    frame();
    for (const n of ["--app-h", "--vv-top", "--kb"]) assert.equal(root.style.getPropertyValue(n), "", `${n} taken off`);

    // A pan with no field focused (Safari's toolbar sliding) is never followed: the shell stays at the top.
    vv.offsetTop = 40;
    fire("focusin");
    frame();
    assert.equal(root.style.getPropertyValue("--vv-top"), "");
  } finally {
    stop?.();
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.requestAnimationFrame = saved.raf;
  }
});

test("viewport.ts: the shell's kind is said on the root (`data-u-platform`) while the viewport is watched, and taken off after", async () => {
  for (const [kind, keyboard] of [["android", true], ["ios", true], ["web", false], ["android", false]]) {
    const root = { dataset: {}, style: { getPropertyValue: () => "", setProperty: () => undefined, removeProperty: () => undefined }, hasAttribute: () => false, clientHeight: 844 };
    const vv = { height: 844, offsetTop: 0, scale: 1, addEventListener: () => undefined, removeEventListener: () => undefined };
    const win = { innerHeight: 844, visualViewport: vv, scrollX: 0, scrollY: 0, scrollTo: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined };
    const body = { matches: () => false, closest: () => null };
    const doc = { documentElement: root, body, activeElement: body, addEventListener: () => undefined, removeEventListener: () => undefined, querySelector: () => null, querySelectorAll: () => [] };
    const saved = { window: globalThis.window, document: globalThis.document, raf: globalThis.requestAnimationFrame };
    globalThis.window = win;
    globalThis.document = doc;
    globalThis.requestAnimationFrame = () => 0;
    let stop = null;
    try {
      // A bridge without `keyboard` (a stub, or a shell that has none) still says what it is.
      const bridge = keyboard ? `{ kind: "${kind}", keyboard: { onInset: () => () => undefined } }` : `{ kind: "${kind}" }`;
      const { startViewport } = await load("shell/viewport", { "./dock": "const KEYBOARD_UP_PX = 80;", "../platform": `const getPlatform = () => (${bridge});` });
      stop = startViewport();
      assert.equal(root.dataset.uPlatform, kind, `${kind}${keyboard ? "" : " (no keyboard)"}: said on the root`);
      stop();
      stop = null;
      assert.ok(!("uPlatform" in root.dataset), `${kind}: taken off when the viewport is no longer watched`);
    } finally {
      stop?.();
      globalThis.window = saved.window;
      globalThis.document = saved.document;
      globalThis.requestAnimationFrame = saved.raf;
    }
  }
});

// ------------------------------------------------------------------ 2. the styles and the Android shell

test("styles: one owner of the notch's room on the phone, no second share in a head, the pan followed", () => {
  const unified = css("design/unified.css");
  assert.match(unified, /--u-safe-t: env\(safe-area-inset-top, 0px\);/, "the device's own top inset");
  assert.match(unified, /--u-safe-b: env\(safe-area-inset-bottom, 0px\);/, "and its foot");
  assert.doesNotMatch(unified, /--pill-safe-/, "no stand-in inset from a native shell");
  // With the keys up the foot's inset is behind them on any device (an iPad's too, #28952 N1), and the phone's dock away.
  assert.match(unified, /\nhtml\[data-u-kb\] \{\s*--u-safe-b: 0px;\s*\}/, "the keyboard puts the foot's inset to 0, on any device");
  assert.match(unified, /html\[data-u-at="phone"\]\[data-u-kb\] \{\s*--u-dock: 0px;\s*\}/, "and the phone's dock away");

  const ux = css("design/sidebar-ux.css");
  assert.ok(ux.includes(".bd .app.r27.phn,.bd .app.r27.phn:not(.side){padding-top:var(--u-safe-t)}"), "the phone frame owns the notch's room, drawer and screen alike");
  assert.ok(ux.includes(".bd .app.r27.phn>.main .u-page>.u-bar,.bd .app.r27.phn>.main:is(.s10k,.iac)>:is(.ccbar,.iac-h){--u-safe-t:0px}"), "a kit bar, a channel bar and the In-app chat's bar inside the frame keep no second share");
  assert.ok(ux.includes(".bd .app.r27.phn>.sh>.wmk{margin-block:0;padding-block:2px}"), "the drawer's lockup is not pulled up into the notch");
  // The lockup on the list's one start edge (owner report, 21 Dec 2026): no head padding before it, its drawing's empty
  // lead pulled out, a full tap under a finger.
  assert.ok(ux.includes(".bd .app.r27.phn>.sh{padding-inline:0}"), "the phone's head keeps no inline padding (board9c's physical 8 zeroed in either direction)");
  assert.ok(ux.includes(".bd .app.r27.phn>.sh>.wmk{margin-inline:-4px auto;padding-inline:0 8px}"), "the phone's lockup on the 16px edge, its end margin pushing what follows to the end");
  assert.ok(ux.includes("@media (pointer:coarse){.bd .app.r27.phn>.sh>.wmk{box-sizing:border-box;display:inline-flex;align-items:center;min-height:var(--u-tap)}}"), "the phone's lockup a full tap under a finger");
  assert.doesNotMatch(ux, /\.u-page\s*\{[^}]*--u-safe-t:\s*0/, "never reset for a whole page: a sheet drawn over the window inside one still needs it");

  const app = css("design/app.css");
  // The pan has one owner (#18443): the page follows it (`body`), and the shell inside it is not moved a second time.
  assert.ok(app.includes("body{position:absolute;z-index:0;inset:0;top:var(--vv-top,0px);width:100%;height:auto}"), "the page follows the visual viewport's pan, and is no fixed element: Safari's bar would keep the first theme's color");
  assert.ok(app.includes(".app.r27{height:var(--app-h,min(100%,100dvh));"), "the shell inside it is not moved again");
  for (const f of ["design/app.css", "design/start.css", "design/unified.css", "onboarding/onboarding.css"]) assert.doesNotMatch(css(f), /--app-top/, `${f}: one owner of the pan`);
  assert.match(app, /\.bd \.app\.r27\.phn>\.th\{display:flex;flex-direction:column;height:100%;min-height:0;/, "a thread fills the frame's box, not the window");
  assert.doesNotMatch(app, /\.bd \.app\.r27\.phn>\.th\{[^}]*var\(--app-h/, "never the window's height inside a padded frame");
  assert.ok(app.includes(".bd .app.r27.phn>.uphr{top:0}"), "the update pill's holder stays at the frame's edge");
  assert.ok(app.includes(".bd .app.r27.phn>.srw .srp{inset:var(--vv-top,0px) 0 auto;box-sizing:border-box;height:var(--app-h,min(100%,100dvh));border-top:var(--u-safe-t) solid var(--ground)}"), "the phone's search clears the notch itself, with a border outside its scroll box (a padding would scroll away)");
  assert.doesNotMatch(app, /\.phn>\.srw \.srp\{[^}]*padding-top:var\(--u-safe-t\)/, "never a padding inset on a box that scrolls itself");
  assert.ok(app.includes(".bd .app.r27.phn>.th>.cmp{flex:none;padding:8px var(--phx) calc(12px + var(--u-safe-b));"), "the composer clears the home indicator, and drops it with the keys up");
  assert.ok(app.includes(".uphc{position:absolute;top:max(12px,var(--u-safe-t));") && app.includes(".phn .uphc{top:calc(max(8px,var(--u-safe-t)) + 60px)}"), "the update pill reads the shared inset");
  const onb = css("onboarding/onboarding.css");
  assert.match(onb, /\.onbw\{position:fixed;inset:0;z-index:20;box-sizing:border-box;height:var\(--app-h,min\(100%,100dvh\)\);border-top:var\(--u-safe-t\) solid var\(--ground\);top:var\(--vv-top,0px\);/, "the first-run guide clears the notch with a border outside its scroll box, and follows the visible viewport");
  assert.doesNotMatch(onb, /\.onbw\{[^}]*padding-top:var\(--u-safe-t\)/, "never a padding inset on a box that scrolls itself");
  assert.ok(css("design/places.css").includes(".pdr{inset:var(--vv-top,0px) 0 auto 0;height:var(--app-h,min(100%,100dvh));width:100%;border:0;border-radius:0;padding-top:var(--u-safe-t);padding-bottom:var(--u-safe-b,env(safe-area-inset-bottom,0px))}"), "the phone's Attach a plugin drawer clears the notch and the home indicator, and is what the keys leave (#22178)");

  // A phone's sheet that stops short of the window's top (the system modal, the setup guide's sheet)
  // stops below the status bar: never a fixed 56px that the 59px notch passes.
  const cap56 = "max(56px,calc(var(--u-safe-t,env(safe-area-inset-top,0px)) + 12px))";
  assert.ok(app.includes(`.dlw.phw{padding:${cap56} 6px 6px;place-items:stretch}`), "the phone's system modal clears the notch");
  assert.ok(css("design/r5a-core.css").includes(`.dlw.gsw.phw{place-items:end stretch;padding:${cap56} 6px 6px}`), "the getting-started sheet clears the notch");
  // An iPad's status bar: the wide frame owns it the way the phone's frame does.
  assert.match(css("design/sidebar-ux.css"), /\.bd \.app\.r27:not\(\.phn\)\{[^}]*box-sizing:border-box;padding-top:var\(--u-safe-t\)/, "the wide frame starts under an iPad's status bar");
  // What sits in that frame takes its height from what the frame has left, never the window's: the sidebar's handles, the sync's hairline.
  assert.ok(ux.includes(".bd .app.r27>.sb-split{position:absolute;top:var(--u-safe-t);bottom:0;"), "the sidebar's resize handle starts under the status bar");
  assert.ok(ux.includes(".bd .app.r27>.sb-pull{position:absolute;top:var(--u-safe-t);bottom:0;"), "and its pull handle");
  assert.ok(css("shell/sync.css").includes(".syb{position:fixed;top:var(--u-safe-t,env(safe-area-inset-top,0px));"), "the sync's hairline runs under the status bar, not behind it");
  // The wide frame's foot: its controls 8px above the frame's foot, as they stand 8px under the column, on a desktop and
  // an iPad alike. A 44px control 8px up keeps its glyph 18-22px over the screen's edge, clear of an iPad's home
  // indicator, so the safe area's 20px is not added under it (it read as a blank band under the member, #37948).
  assert.ok(ux.includes(".bd .app.r27:not(.phn)>.sft{padding-bottom:8px}"), "the sidebar's foot ends 8px under its controls");
  // An Android tablet or foldable alone keeps the inset under the foot: its 3-button bar or taskbar is drawn over it.
  assert.ok(ux.includes('html[data-u-platform="android"] .bd .app.r27:not(.phn)>.sft{padding-bottom:calc(8px + var(--u-safe-b,0px))}'), "an Android tablet's foot clears its navigation bar");
  const footInsets = [...ux.matchAll(/([^{}]*\.sft)\{[^}]*padding-bottom:[^}]*--u-safe-b[^}]*\}/g)].map((m) => m[1].trim());
  assert.deepEqual(footInsets, ['html[data-u-platform="android"] .bd .app.r27:not(.phn)>.sft'], "no foot but Android's stacks the inset under the sidebar's foot (an iPad's, its app's or a Home Screen web app's, keeps 8px)");

  const start = css("design/start.css");
  assert.match(start, /\.gate\{position:relative;display:grid;[^}]*padding:var\(--u-safe-t,env\(safe-area-inset-top,0px\)\) env\(safe-area-inset-right,0px\) var\(--u-safe-b,env\(safe-area-inset-bottom,0px\)\)/, "the sign-in page reads the shared insets");
});

test("styles: the In-app chat's bar and a channel's bar keep one share of the notch, the In-app foot clears an iPad's home indicator, and the sync's chrome knows the In-app bar (#36967)", () => {
  const ux = css("design/sidebar-ux.css");
  // Each bar is named as its pane's own child: `.s10k` is on `.main` itself (ChannelChat.tsx), `.iac` too (InAppChat.tsx).
  assert.ok(ux.includes(".bd .app.r27.phn>.main:is(.s10k,.iac)>:is(.ccbar,.iac-h){--u-safe-t:0px}"), "the channel's and the In-app chat's bars, children of their pane");
  assert.ok(!ux.includes(".s10k .ccbar){--u-safe-t"), "no descendant form left beside it");
  assert.doesNotMatch(ux, /\.main(\.iac|\.s10k)?\{[^}]*--u-safe-t:\s*0/, "never reset for a whole pane: a sheet drawn over the window inside one still needs it");

  const iac = css("design/in-app.css");
  assert.match(iac, /\.phn \.iac-h \{[^}]*padding: calc\(4px \+ var\(--u-safe-t, 0px\)\) 4px 4px;[^}]*min-height: calc\(var\(--u-bar\) \+ var\(--u-safe-t, 0px\)\);/, "the phone's bar reads the inset the frame zeroes for it");
  assert.match(iac, /\n\.iac-foot \{[^}]*padding: 8px var\(--iac-edge\) calc\(18px \+ var\(--u-safe-b, 0px\)\);/, "the wide frame's foot clears an iPad's home indicator, 18px in a tab");
  assert.match(iac, /html:is\(\[data-u-kb\], \[data-u-kb-bar\]\) \.app\.r27:not\(\.phn\) \.iac-foot \{\s*padding-bottom: 18px;\s*\}/, "and drops it under the keys or the Shortcuts Bar");
  assert.match(iac, /@media \(max-height: 500px\) and \(orientation: landscape\) \{\s*\.phn \.iac-foot \{\s*padding-bottom: 10px;\s*\}\s*\}/, "a phone on its side keeps the thin indicator's room alone");
  const at = (q) => iac.indexOf(q);
  assert.ok(at(".phn .iac-foot {") < at("@media (max-height: 500px) and (orientation: landscape)"), "on its side after upright (same weight, later wins)");
  assert.ok(at("@media (max-height: 500px) and (orientation: landscape)") < at("html[data-u-kb] .phn .iac-foot {"), "the keys' 8px last");
  assert.match(iac, /html\[data-u-kb\] \.phn \.iac-foot \{\s*padding-bottom: 8px;\s*\}/, "a phone with the keys up stands on them");

  const src = (f) => readFileSync(resolve(SRC, f), "utf8");
  const head = src("shell/InitialSync.tsx").match(/const HEAD = "([^"]+)";/)?.[1] ?? "";
  assert.ok(head.split(", ").includes(".iac-h"), `the sync's hairline and offline bar know the In-app bar (${head})`);
  const heads = src("shell/SessionChromePill.tsx").match(/const HEADS = \[([^\]]+)\]/)?.[1] ?? "";
  assert.ok(heads.includes('".iac-h"'), `and so does the session chrome (${heads})`);
  const sync = css("shell/sync.css");
  assert.ok(sync.includes(".iac-h>.sy-st+.iac-tools"), "the words take the In-app tools' push");
  assert.match(iac, /\n\.bd \.app\.r27 > \.main\.iac,\n\.bd \.app\.r27\.phn > \.main\.iac \{[^}]*\n {2}gap: 0;/, "the In-app pane's rows meet: none of `.main`'s 12px between them");
  assert.ok(sync.includes(".app.r27 .main.iac>.sy-off.sy-off{grid-row:2;margin-top:0;padding-inline:var(--u-gutter,16px)}"), "so the offline bar in its second row is flush under its bar with nothing to take back");
});

test("styles: a phone on its side keeps the wide frame out of the notch, left and right (#24805 N5)", () => {
  const unified = css("design/unified.css");
  assert.match(unified, /--u-safe-l: env\(safe-area-inset-left, 0px\);/, "the device's own left inset");
  assert.match(unified, /--u-safe-r: env\(safe-area-inset-right, 0px\);/, "and its right");
  const ux = css("design/sidebar-ux.css");
  // The frame owns both sides, as it owns an iPad's status bar: 0 on a desktop and an iPad, the notch's room on a phone
  // on its side, so the rail starts past it and the pane ends before it.
  assert.match(ux, /\.bd \.app\.r27:not\(\.phn\)\{[^}]*padding-top:var\(--u-safe-t\);padding-inline-end:var\(--u-safe-end\);padding-bottom:0\}/, "the pane's end before the end inset");
  assert.ok(ux.includes(".bd .app.r27:not(.phn,.sb-off){padding-inline-start:var(--u-safe-start)}"), "the rail past the start inset");
  // The start and end insets are the screen's own sides read by the words' direction: right to left the notch on the
  // right is the start's (itm_01MABWK50YHF71B67JRMC12ECK).
  assert.ok(ux.includes(".bd .app.r27{--u-safe-start:var(--u-safe-l,0px);--u-safe-end:var(--u-safe-r,0px)}"), "left to right: left is the start");
  assert.ok(ux.includes(".bd .app.r27:is([dir=rtl],[dir=rtl] *){--u-safe-start:var(--u-safe-r,0px);--u-safe-end:var(--u-safe-l,0px)}"), "right to left: right is the start");
  assert.doesNotMatch(ux, /\.bd \.app\.r27:not\(\.phn[^)]*\)\{[^}]*padding-(left|right|inline-start|inline-end):0[;}]/, "never zeroed for the wide frame again");
  // Folded: the pane past the pull strip, the strip past the notch.
  assert.ok(ux.includes('.bd .app.r27.sb-off{grid-template-columns:minmax(0,1fr);grid-template-areas:"main" "main" "main";column-gap:0;min-width:0;padding-inline-start:calc(16px + var(--u-safe-start))}'), "a mouse's folded pane past its 12px strip and the notch");
  assert.ok(ux.includes(".bd .app.r27.sb-off{padding-inline-start:calc(44px + var(--u-safe-start))}"), "a finger's past its 44px strip and the notch");
  assert.ok(ux.includes(".bd .app.r27>.sb-pull{position:absolute;top:var(--u-safe-t);bottom:0;inset-inline:var(--u-safe-start) auto;"), "the pull strip starts past the notch");
  // The open column's edge is placed by the grid on the column's own track, whose lines start past the frame's own
  // `padding-inline-start:var(--u-safe-start)` (above): it needs no room of its own for the notch, and never reads `--col-w`.
  assert.ok(ux.includes(".bd .app.r27>.sb-split{position:absolute;top:var(--u-safe-t);bottom:0;grid-column:2/3;grid-row:auto;inset-inline:auto -6px;"), "a mouse's column edge on the column's edge, in the grid past the notch");
  assert.ok(ux.includes(".bd .app.r27>.sb-split{inset-inline-end:calc(0px - var(--sb-gap));width:20px}"), "a finger's on the pane's start");
  assert.doesNotMatch(ux, /\.sb-split\{[^}]*var\(--col-w/, "the edge never reads the column's width");
  // Previewing the fold the strip leaves the grid (the column is gone), so it takes the notch's room itself.
  assert.ok(ux.includes(".bd .app.r27.sb-off>.sb-split{grid-column:auto;inset-inline:var(--u-safe-start) auto}"), "previewing the fold, on the notch's edge");
  // A pull is measured inward from the strip's own start edge (its left; right to left, its right), as the column is
  // laid out from there (`pullX`, sidebar-rtl-frame.test.mjs).
  const resize = readFileSync(resolve(SRC, "shell/SidebarResize.tsx"), "utf8");
  assert.match(resize, /const r = strip\.getBoundingClientRect\(\);\s*box = \{ left: r\.left, right: r\.right \};\s*rtl = rtlOf\(strip\);\s*startX = lastX = inward\(e\.clientX\);/, "the pull's start from the strip's start edge");
  assert.match(resize, /const x = inward\(e\.clientX\);\s*speed = pullSpeed\(speed, x - lastX, e\.timeStamp - lastT\);\s*lastT = e\.timeStamp;\s*lastX = x;\s*if \(!pulled && Math\.abs\(x - startX\) > slop\)/, "its moves (a finger's slop or a mouse's, pullSlop)");
  assert.ok(resize.includes("edgePull(lastX, vw(), sides())"), "each frame drawn from the strip's left");
  assert.match(resize, /const up = \(e: PointerEvent\) => \{[\s\S]*?finish\(inward\(e\.clientX\), e\.timeStamp\);\s*\};/, "and where it is let go");
  assert.match(resize, /const finish = \(x: number, t: number\) => \{[\s\S]*?const next = pullRelease\(startX, x, /, "worked out from there");
});

test("styles: the column's widest counts the notch's room, and what floats over the wide frame clears an iPad's and a sideways phone's insets (#24805 N5, #28952 N1)", () => {
  // The shell measures what the frame keeps each side as the frame reads it, and spends it out of the column's widest.
  const resize = readFileSync(resolve(SRC, "shell/SidebarResize.tsx"), "utf8");
  assert.ok(resize.includes("padding-inline:var(--u-safe-l, env(safe-area-inset-left, 0px)) var(--u-safe-r, env(safe-area-inset-right, 0px))"), "a 0x0 probe of the frame's side insets");
  for (const call of ["defaultSidebarWidth(vw(), sides())", "clampSidebarWidth(c, vw(), sides())", "edgeDrag(startWidth + edgeDelta(x, startX, rtl), vw(), sides())", "splitterKey(e.key, e.shiftKey, sidebarWidth(), vw(), sides(), rtlOf(e.currentTarget as HTMLElement))", "maxSidebarWidth(vw(), sides())", "edgePull(lastX, vw(), sides())", "pullRelease(startX, x, vw(), chosen() ?? defaultSidebarWidth(vw(), sides()), sides())"]) assert.ok(resize.includes(call), `the insets reach ${call.split("(")[0]}`);
  assert.doesNotMatch(resize, /(Sidebar|edge|splitter|pull)\w*\([^)]*vw\(\)\)/, "no width is worked out without them");
  const pure = readFileSync(resolve(SRC, "shell/sidebarResize.ts"), "utf8");
  assert.match(pure, /export function reservedWidth\(viewportWidth: number, sides = 0\)/, "the budget takes them");
  assert.match(pure, /const gaps = sidebarGap\(viewportWidth\)/, "the gaps still follow the window's own width, as the media queries do");

  // With the keys up the foot's inset is 0 on any device: an iPad's sidebar foot, composer and pane drop their 20px.
  assert.match(css("design/unified.css"), /(^|\})\s*html\[data-u-kb\]\s*\{\s*--u-safe-b: 0px;\s*\}/);

  // The wide pane's foot clears the home indicator; a screen that pads its own keeps its own (`:where`).
  const app = css("design/app.css");
  assert.ok(app.includes(".app.r27:where(:not(.phn))>.main{padding-bottom:calc(24px + var(--u-safe-b,0px))}"), "the pane's foot past the home indicator");
  assert.ok(css("design/assistant.css").includes(".app.r27:where(:not(.phn))>.main.asx{padding-bottom:calc(16px + var(--u-safe-b,0px))}"), "the Assistant's composer too");
  assert.doesNotMatch(app, /\.bd \.app\.r27:not\(\.phn\)\s*>\s*\.main\{[^}]*padding-bottom/, "never over a screen's own padding");

  // What floats over the frame: each edge 0 on a desktop, so the desktop keeps its 8px, 24px and 32px.
  assert.ok(css("design/places.css").includes(".pdr{--ctl:var(--control);--sub:var(--panel);--step:var(--control);--surf:var(--panel);position:fixed;inset:calc(max(8px,var(--u-safe-t,0px)) + var(--vv-top,0px)) max(8px,var(--u-safe-r,0px)) calc(max(8px,var(--u-safe-b,0px)) + var(--kb,0px)) auto;"), "Places' drawer clears the status bar, the home indicator and a right inset");
  const canvas = css("design/canvas.css");
  assert.ok(canvas.includes("--rv-t:max(24px,calc(var(--u-safe-t,0px) + 12px));--rv-b:max(24px,calc(var(--u-safe-b,0px) + 12px));--rv-l:max(24px,calc(var(--u-safe-l,0px) + 16px));--rv-r:max(24px,calc(var(--u-safe-r,0px) + 16px))"), "the review overlay's edges from the insets");
  assert.ok(canvas.includes("top:calc(var(--vv-top,0px) + var(--rv-t))") && canvas.includes("height:calc(var(--app-h,100dvh) - var(--rv-t) - var(--rv-b))") && canvas.includes("width:min(var(--rvw),calc(100vw - var(--rv-l) - var(--rv-r)))"), "and its place and size");
  // Its sides each from their own inset: a symmetric 24px would start the box at 44px, under an Android's 48px cutout.
  assert.ok(canvas.includes("position:fixed;inset:24px var(--rv-r) 24px var(--rv-l);"), "the review overlay's sides from the insets");
  const veil = "padding:max(32px,calc(var(--u-safe-t,0px) + 12px)) max(32px,calc(var(--u-safe-r,0px) + 16px)) max(32px,calc(var(--u-safe-b,0px) + 12px)) max(32px,calc(var(--u-safe-l,0px) + 16px))";
  assert.ok(css("design/board9c.css").includes(`.dlw{position:absolute;inset:0;z-index:8;display:grid;place-items:center;${veil};`), "the system modal's veil");
  assert.ok(css("design/ask.css").includes(`:where(.th .ask) .dlw,.dlw:where(.th .ask){position:absolute;inset:0;z-index:8;display:grid;place-items:center;${veil};`), "and in a thread's ask");
  assert.ok(app.includes(".app>.srw .pal{position:absolute;z-index:3;top:max(56px,calc(var(--u-safe-t,0px) + 16px));"), "Search's window");
  assert.ok(css("design/mobile-composer-fixes.css").includes("top:calc(var(--vv-top,0px) + max(56px,12dvh,calc(var(--u-safe-t,0px) + 16px)))"), "Attach's window");
  assert.match(css("design/unified.css"), /\.u-toast-stack \{[^}]*right: calc\(16px \+ var\(--u-safe-r\)\);[^}]*max-width: calc\(100vw - 24px - var\(--u-safe-l\) - var\(--u-safe-r\)\);/, "the toasts' corner past a right inset");
});

test("styles: the screens that scroll inside themselves end each scroller past an iPad's home indicator, on the wide frame only (N2)", () => {
  // The Board, the Wiki and an outcome zero the pane's foot padding (`.main{padding:0}`), so the frame's own
  // `24px + --u-safe-b` never reaches them: each scroller holds the indicator's room. A phone's dock already holds it,
  // so every rule is the wide frame's (`:not(.phn)`); `--u-safe-b` is 0 on a desktop and with the keys up.
  const app = css("design/app.css");
  for (const rule of [
    ".app.r27:not(.phn)>.main.s10m .ab-tree{padding-bottom:calc(16px + var(--u-safe-b,0px))}",
    ".app.r27:not(.phn)>.main.s10m.ab-b .ab-tree{padding-bottom:calc(8px + var(--u-safe-b,0px))}",
    ".app.r27:not(.phn)>.main.s10m .ab-app.tree-off .ab-tree{padding-bottom:0}",
    ".app.r27:not(.phn)>.main.s10m .ab-foot{padding-bottom:calc(10px + var(--u-safe-b,0px))}",
    ".app.r27:not(.phn)>.main.s10m .ab-newp{bottom:calc(52px + var(--u-safe-b,0px))}",
    ".app.r27:not(.phn)>.main.s10m .ab-ipane{padding-bottom:calc(20px + var(--u-safe-b,0px))}",
  ]) assert.ok(app.includes(rule), `the Board: ${rule}`);
  assert.match(app, /@container board \(max-width:859px\)\{\s*\.app\.r27:not\(\.phn\)>\.main\.s10m \.ab-tree\{padding-bottom:calc\(24px \+ var\(--u-safe-b,0px\)\)\}\s*\}/, "the tree's sheet under 860 too");
  // The wide frame's foot is the one rule that gives the Board's foot the home indicator's room: the narrow board's own
  // `max(10px, --u-safe-b)` is gone (it lost to this one on the wide frame, and on a phone the dock holds the room).
  const narrow = app.slice(app.indexOf("@container board (max-width:859px)"));
  assert.ok(narrow.length > 0 && app.includes("@container board (max-width:859px)"), "the narrow board's block");
  assert.doesNotMatch(app, /\.s10m \.ab-foot\{padding-bottom:max\(10px,var\(--u-safe-b/, "no narrow-board foot rule of its own");
  assert.equal((app.match(/\.ab-foot\{[^}]*--u-safe-b/g) ?? []).length, 1, "one rule holds the foot's room");
  const wiki = css("wiki/wiki.css");
  // The screen's own list and page only (`>.wk-app>`): the Docs sheet is drawn in place inside `.main.wk` (no portal),
  // and its list keeps the sheet's 0 (`.wk-pagesheet .wk-insheet .wk-nav{padding:0}`).
  assert.ok(wiki.includes(".app.r27:not(.phn)>.main.wk:not(.wk-ph)>.wk-app>.wk-nav{padding-bottom:calc(16px + var(--u-safe-b,0px))}"), "the Wiki's list");
  assert.ok(wiki.includes(".app.r27:not(.phn)>.main.wk:not(.wk-ph)>.wk-app>.wk-pane{padding-bottom:calc(64px + var(--u-safe-b,0px))}"), "the Wiki's page");
  assert.doesNotMatch(wiki, /\.main\.wk[^{},]*\s\.wk-(nav|pane)\{[^}]*--u-safe-b/, "no descendant rule that reaches the Docs sheet's list");
  assert.ok(wiki.includes(".wk-pagesheet .wk-insheet .wk-nav{min-width:0;max-width:100%;padding:0;"), "the Docs sheet's list keeps its 0");
  assert.ok(css("design/r5a-work.css").includes(".app.r27:not(.phn)>.main.s10e.tko>.sp>.pn{padding-bottom:calc(24px + var(--u-safe-b,0px))}"), "an outcome's list and its open task");
  // Never on a phone, nor on what a phone draws (`.phn`, `.wk-ph`): no second share of the foot over the dock's.
  for (const [name, sheet] of [["app.css", app], ["wiki.css", wiki], ["r5a-work.css", css("design/r5a-work.css")]]) {
    assert.doesNotMatch(sheet, /(?<!:not\()\.phn[^{},]*>\.main\.(s10m|wk|s10e)[^{},]*\{[^}]*--u-safe-b/, `${name}: no phone rule adds the foot's inset`);
  }
});

test("Android: MainActivity leaves the window's insets to Capacitor's SystemBars listener on the decor view", () => {
  const kt = readFileSync(ANDROID, "utf8");
  // Any listener at all, on any view or written any way (`window.decorView`, `findViewById(...)`, a local, `ViewCompat.`):
  // one on the decor view replaces Capacitor's (one per view), and one on a child consumes the insets before the page.
  assert.doesNotMatch(kt, /setOnApplyWindowInsetsListener\s*\(/, "a listener of its own would replace or eat Capacitor's");
  assert.doesNotMatch(kt, /\.onApplyWindowInsets\s*\(|WindowInsetsCompat\.CONSUMED|consumeSystemWindowInsets/, "nor are the insets consumed by hand");
  assert.doesNotMatch(kt, /--pill-safe-/, "no stand-in inset written on the page");
  assert.match(kt, /enableEdgeToEdge\(/, "still drawn edge to edge");
});

// ------------------------------------------------------------------ 3. in a real browser

const SHOTS = process.env.SAFE_AREA_SHOTS ? resolve(process.env.SAFE_AREA_SHOTS) : "";
const JPEG = Number(process.env.SHOT_JPEG ?? 0);
const ONLY = process.env.SHOT_DEVICES ? new Set(process.env.SHOT_DEVICES.split(",").map((x) => x.trim())) : null;
// The screen scale each browser launches at (openApp `scale`; a CDP scale is ignored): 1x for small JPEGs.
const DSF = JPEG ? 1 : 2;
const SAFE = { top: 59, bottom: 34 };
const DEVICES = [
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: DSF, mobile: true }, touch: true, safe: SAFE },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: DSF, mobile: false }, touch: true, safe: null },
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: DSF, mobile: false }, touch: false, safe: null },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];

/** In the page: the first shown head of these, its box, its first drawn control's top, and the frame's and foot's edges. */
const MEASURE = (selectors) => `(() => {
  const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity !== 0; };
  let head = null, sel = null;
  for (const q of ${J(selectors)}) { head = [...document.querySelectorAll(q)].find(shown) ?? null; if (head) { sel = q; break; } }
  if (!head) return null;
  const r = head.getBoundingClientRect();
  const ink = [...head.querySelectorAll('h1, h2, button, a, input, [role=button], svg')].filter(shown).map((e) => e.getBoundingClientRect().top);
  const app = document.querySelector('.app.r27')?.getBoundingClientRect() ?? null;
  const cmp = document.querySelector('.app.r27 > .th > .cmp');
  const pane = [...document.querySelectorAll('.app.r27 > .main, .app.r27 > .th, .app.r27.side > .col')].find(shown)?.getBoundingClientRect() ?? null;
  const root = getComputedStyle(document.documentElement);
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;height:var(--u-safe-t);width:0;visibility:hidden';
  document.body.append(probe);
  const safeT = probe.getBoundingClientRect().height;
  probe.remove();
  return {
    sel, top: Math.round(r.top), ink: ink.length ? Math.round(Math.min(...ink)) : Math.round(r.top), height: Math.round(r.height),
    padTop: parseFloat(getComputedStyle(head).paddingTop), safeT, vh: innerHeight,
    app: app && { top: Math.round(app.top), bottom: Math.round(app.bottom) },
    cmp: cmp && shown(cmp) ? Math.round(cmp.getBoundingClientRect().bottom) : null,
    pane: pane && { top: Math.round(pane.top), bottom: Math.round(pane.bottom) },
    cmpPad: cmp && shown(cmp) ? parseFloat(getComputedStyle(cmp).paddingBottom) : null,
    srp: (() => { const e = document.querySelector('.srp'); if (!e || !shown(e)) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; })(),
    srpClip: (() => { const e = document.querySelector('.srp'); return e && shown(e) ? e.clientTop : null; })(),
    gate: (() => { const e = document.querySelector('.gate'); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; })(),
    mainPad: (() => { const e = document.querySelector('.app.r27:not(.phn) > .main'); return e && shown(e) ? parseFloat(getComputedStyle(e).paddingBottom) : null; })(),
    mainCmp: (() => { const e = [...document.querySelectorAll('.app.r27:not(.phn) > .main .cmp')].find(shown); return e ? Math.round(e.getBoundingClientRect().bottom) : null; })(),
    sftBox: (() => { const e = document.querySelector('.app.r27 > .sft'); if (!e || !shown(e)) return null; return { bottom: Math.round(e.getBoundingClientRect().bottom), padB: parseFloat(getComputedStyle(e).paddingBottom) }; })(),
    sft: (() => { const e = document.querySelector('.app.r27 > .sft'); if (!e || !shown(e)) return null; const c = [...e.querySelectorAll('button, a, [role=button]')].filter(shown).map((x) => x.getBoundingClientRect().bottom); return c.length ? Math.round(Math.max(...c)) : null; })(),
    vvTop: root.getPropertyValue('--vv-top').trim(),
    mode: document.documentElement.dataset.mode ?? '',
  };
})()`;

/**
 * In the page: where the sidebar head's lockup sits (owner report, 21 Dec 2026: on the phone it sat at 32, off the list's
 * 16): the link's box, the drawing's box, the buddy's own first drawn column (its body's outline, the drawing's
 * empty viewBox lead left out) and its tap height, against the start edge it lines up on. A phone's is the list's one start
 * edge: the Home tile's and the root's name's (`.col > .pj`, its 16px start padding in). A desktop's and an iPad's is the
 * rail icons' edge: the first rail tile's icon, centred in it (20px).
 */
const LOCKUP = `(() => {
  const sh = document.querySelector('.app.r27 > .sh');
  const wmk = sh?.querySelector(':scope > .wmk');
  if (!wmk) return null;
  const svg = [...wmk.querySelectorAll(':scope > svg')].find((s) => getComputedStyle(s).display !== 'none') ?? null;
  const box = (e) => { const r = e.getBoundingClientRect(); return { left: +r.left.toFixed(2), right: +r.right.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }; };
  // The buddy's body (the lockup's first path, turned 12deg): its outline sampled along its length and taken to the
  // screen, so the edge is the drawn one (getBBox() bounds the turned box, about 1.8px further out). \`outline\`: with
  // its stroke's half too, the edge the Paper lockup's dark outline draws (on Ink it is the ground's own colour).
  let drawn = null, outline = null;
  if (svg) {
    const body = svg.querySelector('path');
    const m = body.getScreenCTM(), len = body.getTotalLength();
    let min = Infinity;
    for (let i = 0; i <= 720; i += 1) { const q = body.getPointAtLength((len * i) / 720); min = Math.min(min, m.a * q.x + m.c * q.y + m.e); }
    drawn = +min.toFixed(2);
    outline = +(min - (parseFloat(body.getAttribute('stroke-width')) || 0) / 2 * Math.hypot(m.a, m.b)).toFixed(2);
  }
  const tile = document.querySelector('.app.r27 > .rail button');
  const pj = document.querySelector('.app.r27 > .col > .pj');
  const phone = !!document.querySelector('.app.r27.phn');
  const t = tile ? tile.getBoundingClientRect() : null;
  const pjStart = pj ? +(pj.getBoundingClientRect().left + parseFloat(getComputedStyle(pj).paddingInlineStart)).toFixed(2) : null;
  return {
    phone, wmk: box(wmk), svg: svg && box(svg), drawn, outline, buddy: getComputedStyle(wmk, '::before').content !== 'none',
    tile: t && { left: +t.left.toFixed(2), width: +t.width.toFixed(2) },
    icon: t ? +(phone ? t.left : t.left + (t.width - 20) / 2).toFixed(2) : null,
    pj: pjStart,
    sh: { padStart: parseFloat(getComputedStyle(sh).paddingInlineStart), padLeft: parseFloat(getComputedStyle(sh).paddingLeft), padRight: parseFloat(getComputedStyle(sh).paddingRight) },
    vw: innerWidth,
  };
})()`;
/** The lockup's buddy on the start edge (within 1px of 16 and of what it lines up on, its body and its outline), its link and drawing clear of the window's edge, a full tap under a finger. */
function lockupHolds(l, { touch }, what) {
  assert.ok(l && l.svg, `${what}: the lockup is drawn in the head (${J(l)})`);
  assert.equal(l.buddy, false, `${what}: the full lockup, not the buddy alone (${J(l)})`);
  assert.ok(Math.abs(l.svg.width - 120) < 0.5, `${what}: the lockup at its brand minimum, 120 (${J(l)})`);
  assert.ok(l.wmk.left >= 8 - 0.5, `${what}: the link keeps 8px off the window's edge (${J(l)})`);
  assert.ok(Math.abs(l.svg.left - 12) <= 0.5, `${what}: the drawing starts at 12, its empty lead before the buddy (${J(l)})`);
  assert.ok(Math.abs(l.drawn - 16) <= 1, `${what}: the buddy starts on the 16px edge (${J(l)})`);
  assert.ok(Math.abs(l.outline - 16) <= 1, `${what}: and its outline too (${J(l)})`);
  assert.ok(l.icon !== null && Math.abs(l.drawn - l.icon) <= 1, `${what}: the buddy on the ${l.phone ? "Home tile's" : "rail icons'"} edge (${J(l)})`);
  if (l.phone) {
    assert.ok(Math.abs(l.drawn - l.pj) <= 1, `${what}: the buddy on the root's name's edge (${J(l)})`);
    assert.equal(l.sh.padStart, 0, `${what}: the head keeps no start padding of its own (${J(l)})`);
    assert.deepEqual([l.sh.padLeft, l.sh.padRight], [0, 0], `${what}: nor any on either side (${J(l)})`);
  }
  if (touch) assert.ok(l.wmk.height >= 44 - 0.5, `${what}: a full 44px tap under a finger (${J(l)})`);
}

const HEADS = {
  home: [".app.r27.phn.side > .sh", ".app.r27 > .sh"],
  thread: [".app.r27 > .th > .thh"],
  inbox: [".app.r27 > .main .u-page > .u-bar", ".app.r27 > .main > .pgh", ".app.r27 > .main"],
  settings: [".app.r27 > .main .u-page > .u-bar", ".app.r27 > .main > .pgh", ".app.r27 > .main"],
  search: [".srp .pgh", ".srp", ".pal"],
  queue: [".app.r27 > .main > .pgh", ".app.r27 > .main .pgh", ".app.r27 > .main"],
  signin: [".gate > .gth"],
};

/** What env(safe-area-inset-*) gives in the page now: top, right, bottom, left. */
const ENV_ALL = `(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;padding:env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px)'; document.body.append(d); const s = getComputedStyle(d); const v = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat); d.remove(); return v; })()`;
/**
 * The device reports these insets (`viewport-fit=cover`), so env() itself is what the app reads. Where this Chrome
 * cannot override them, `--u-safe-t` / `--u-safe-b` / `--u-safe-l` / `--u-safe-r` are stood in on the root (the phone's
 * keyboard rule still puts the foot to 0 over it). Says which.
 */
async function insets(app, safe) {
  const t = safe?.top ?? 0, r = safe?.right ?? 0, b = safe?.bottom ?? 0, l = safe?.left ?? 0;
  const sim = (css) => app.run(`(() => { let s = document.getElementById('safe-sim'); if (!s) { s = document.createElement('style'); s.id = 'safe-sim'; document.head.append(s); } s.textContent = ${J(css)}; return true; })()`);
  await sim("");
  const sent = await app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: t, topMax: t, left: l, leftMax: l, right: r, rightMax: r, bottom: b, bottomMax: b } }).then(() => true, () => false);
  if (sent && (await app.run(ENV_ALL)).every((x, i) => Math.abs(x - [t, r, b, l][i]) <= 0.5)) return "env";
  await sim(t || r || b || l ? `:root{--u-safe-t:${t}px;--u-safe-r:${r}px;--u-safe-b:${b}px;--u-safe-l:${l}px}` : "");
  return "stood-in";
}
/**
 * The visual viewport panned 120px with 480px left, as viewport.ts writes it (or put back). viewport.ts measures again
 * after a focus (120, 300, 550ms) and a blur (80, 250, 450ms) and takes off any --app-h / --vv-top then, so a pan is put
 * on only once those have run: every pan (thread, search, sign-in) shares that guard, and each measure of a pan says
 * the pan was still on when it was taken (`pannedHolds`).
 */
async function pan(app, on) {
  if (on) await sleep(650);
  return app.run(`(() => { const s = document.documentElement.style; ${on ? "s.setProperty('--vv-top', '120px'); s.setProperty('--app-h', '480px');" : "s.removeProperty('--vv-top'); s.removeProperty('--app-h');"} return true; })()`);
}
/** Panned 120px with 480px left: the box starts at the visible viewport's top and ends at its foot, its head under the inset. */
function pannedHolds(m, box, safe, what) {
  assert.equal(m.vvTop, "120px", `${what}: the pan survived viewport.ts's measures, so this is a panned page (${J(m)})`);
  assert.ok(box && box.top === 120 && box.bottom === 600, `${what}: from the visible viewport's top to its foot (${J(m)})`);
  assert.ok(m.top >= 120 + safe.top - 0.5 && m.top <= 120 + safe.top + 16 && m.ink <= 120 + safe.top + 24, `${what}: its head under the inset, once (${J(m)})`);
}

/** A picture of the page: a PNG, or with SHOT_JPEG a JPEG of that quality. */
async function keep(app, tag) {
  if (!JPEG) return app.shot(join(SHOTS, `${tag}.png`));
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG });
  writeFileSync(join(SHOTS, `${tag}.jpg`), Buffer.from(g.data, "base64"));
}

/** The head sits under the inset: never behind it, never a second inset lower. */
function holds(m, safe, what) {
  assert.ok(m, `${what}: a head is drawn`);
  const t = safe?.top ?? 0;
  assert.ok(Math.abs(m.safeT - t) <= 0.5, `${what}: --u-safe-t is ${t}px (${J(m)})`);
  if (!safe) {
    assert.ok(m.top >= 0, `${what}: the head is on screen (${J(m)})`);
    return;
  }
  // The notch's room is taken from the frame's box, never added below it: the shown pane ends inside the frame, and
  // the frame at the window's foot.
  if (m.app) assert.ok(m.app.bottom <= m.vh + 0.5, `${what}: the frame ends on the screen (${J(m)})`);
  if (m.app) assert.ok(m.pane && m.pane.bottom <= m.app.bottom + 0.5 && m.pane.top >= m.app.top + t - 0.5, `${what}: the pane sits inside the frame, under the inset (${J(m)})`);
  assert.ok(m.top >= t - 0.5 && m.top <= t + 16, `${what}: the head starts under the ${t}px inset, once (${J(m)})`);
  assert.ok(m.ink >= t - 0.5 && m.ink <= t + 24, `${what}: its first control clears the status bar, with no second inset (${J(m)})`);
}

test("a real phone, Ink and Paper, an iPhone's insets: every head under the status bar once; the desktop and the tablet keep none", { skip: !process.env.CHROME && "CHROME is not set" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const notes = { via: {} };
  const app = await openApp({ width: 390, height: 844, scale: DSF, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    const shot = (tag, on = app) => (SHOTS ? keep(on, tag) : undefined);
    const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
    const settle = () => sleep(350);
    const devices = SHOTS ? DEVICES.filter((d) => !ONLY || ONLY.has(d.name)) : DEVICES.filter((d) => d.name === "phone").concat(DEVICES.filter((d) => d.name !== "phone").map((d) => ({ ...d, quick: true })));
    for (const d of devices) {
      await app.send("Emulation.setDeviceMetricsOverride", d.size);
      await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      for (const [mode, theme] of d.quick ? MODES.slice(0, 1) : MODES) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
        await app.send("Emulation.setEmulatedMedia", { features: d.touch ? FINGER : [] });
        const tag = `${d.name}-${theme}`;
        notes.via[tag] = await insets(app, d.safe);
        const check = async (screen, sel) => {
          await settle();
          const m = await app.run(MEASURE(sel));
          notes[`${tag}-${screen}`] = m;
          await shot(`${tag}-${screen}`);
          holds(m, d.safe, `${tag} ${screen}`);
          return m;
        };

        await go({ project: null, screen: { kind: "none" } });
        await app.until(`!!document.querySelector('.app.r27 > .sh')`, 15_000);
        await check("home", HEADS.home);
        const lk = await app.run(LOCKUP);
        notes[`${tag}-home-lockup`] = lk;
        lockupHolds(lk, d, `${tag} home`);
        if (d.name === "phone") {
          // A right-to-left frame mirrors it: the lockup on the start edge (the right), 12px in, the link 8px clear.
          await app.run(`(document.documentElement.dir = 'rtl', true)`);
          await settle();
          const r = await app.run(LOCKUP);
          await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
          notes[`${tag}-home-lockup-rtl`] = r;
          assert.ok(r && r.svg && Math.abs(r.vw - r.svg.right - 12) <= 0.5, `${tag} home rtl: the drawing ends 12px from the start (right) edge (${J(r)})`);
          assert.ok(r.vw - r.wmk.right >= 8 - 0.5, `${tag} home rtl: the link keeps 8px off the window's edge (${J(r)})`);
          // board9c's physical 8px on the left would be the head's end in a right-to-left frame: none on either side.
          assert.deepEqual([r.sh.padLeft, r.sh.padRight], [0, 0], `${tag} home rtl: the head keeps no inline padding on either side (${J(r)})`);
          await settle();
        }

        await go({ project, screen: { kind: "thread", id: thread } });
        await app.until(`!!document.querySelector('.app.r27 > .th > .thh') && !!document.querySelector('.th form.comp')`, 15_000);
        const th = await check("thread", HEADS.thread);
        if (d.safe) {
          assert.ok(th.cmp !== null && th.cmp <= th.vh + 0.5, `${tag} thread: the composer ends on the screen (${J(th)})`);
          assert.equal(th.cmpPad, 12 + d.safe.bottom, `${tag} thread: the composer clears the home indicator (${J(th)})`);
          // The visual viewport panned 120px down with the keyboard up, as viewport.ts writes it: the whole shell moves
          // with it, its head still under the inset, its foot at the visible viewport's foot, the composer on the keys.
          await pan(app, true);
          await app.run(`(document.documentElement.dataset.uKb = '', true)`);
          await settle();
          const p = await app.run(MEASURE(HEADS.thread));
          notes[`${tag}-thread-panned`] = p;
          await shot(`${tag}-thread-panned`);
          pannedHolds(p, p.app, d.safe, `${tag} panned thread`);
          assert.ok(p.cmp !== null && p.cmp <= 600.5, `${tag} panned: the composer above the keys (${J(p)})`);
          assert.equal(p.cmpPad, 12, `${tag} panned: no home indicator's room over the keys (${J(p)})`);
          await app.run(`(delete document.documentElement.dataset.uKb, true)`);
          await pan(app, false);
        }

        await go({ project: null, screen: { kind: "needs" } });
        await app.until(`!!document.querySelector('.app.r27 > .main')`, 15_000);
        await check("inbox", HEADS.inbox);

        await go({ project: null, screen: { kind: "settings-page" } });
        await app.until(`!!document.querySelector('.app.r27 > .main .u-page > .u-bar, .app.r27 > .main .us-page')`, 15_000);
        await check("settings", HEADS.settings);

        // A legacy head (`.main > .pgh`, Step 0 class 5): a project's Queue.
        await go({ project, screen: { kind: "queue" } });
        await app.until(`!!document.querySelector('.app.r27 > .main.s10h')`, 15_000);
        await check("queue", HEADS.queue);

        // Search: the dock's tab on the phone, ⌘K elsewhere.
        if (d.name === "phone") await app.until(`(document.querySelector('.u-dock-b[data-tab=search]')?.click(), !!document.querySelector('.srp'))`, 10_000);
        else {
          await go({ project: null, screen: { kind: "none" } });
          await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true })), true)`);
          await app.until(`!!document.querySelector('.srp, .pal')`, 10_000);
        }
        // The field's focus is taken, as a press on the page would: the check is the head, not the keyboard (pan() waits
        // out viewport.ts's measures after the blur before it pans).
        await app.run(`(document.activeElement?.blur?.(), true)`);
        const sr = await check("search", HEADS.search);
        if (d.safe) assert.equal(sr.srpClip, d.safe.top, `${tag} search: the inset is a border outside the scroll box, so results never scroll under the status bar (${J(sr)})`);
        if (d.safe) {
          await pan(app, true);
          await settle();
          const p = await app.run(MEASURE(HEADS.search));
          notes[`${tag}-search-panned`] = p;
          await shot(`${tag}-search-panned`);
          pannedHolds(p, p.srp, d.safe, `${tag} panned search`);
          await pan(app, false);
        }
        await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
      }
    }

    // The sign-in page, on a hub-less address: its lockup under the inset, once; and with the visible viewport panned.
    if (ONLY && !ONLY.has("phone")) return;
    const gate = await openApp({ width: 390, height: 844, gate: true, scale: DSF, signal: t.signal });
    try {
      await gate.send("Emulation.setDeviceMetricsOverride", DEVICES[0].size);
      await gate.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const [mode, theme] of MODES) {
        await gate.send("Page.navigate", { url: `http://127.0.0.1:${gate.port}/?mode=${mode}` });
        await gate.until(`!!document.querySelector('.gate > .gth')`, 30_000);
        await gate.send("Emulation.setEmulatedMedia", { features: FINGER });
        notes.via[`phone-${theme}-signin`] = await insets(gate, SAFE);
        await sleep(350);
        const m = await gate.run(MEASURE(HEADS.signin));
        notes[`phone-${theme}-signin`] = m;
        await shot(`phone-${theme}-signin`, gate);
        holds(m, SAFE, `phone ${theme} sign-in`);
        // As with the search, pan() waits out viewport.ts's measures after the blur before it pans.
        await gate.run(`(document.activeElement?.blur?.(), true)`);
        await pan(gate, true);
        await sleep(350);
        const p = await gate.run(MEASURE(HEADS.signin));
        notes[`phone-${theme}-signin-panned`] = p;
        await shot(`phone-${theme}-signin-panned`, gate);
        pannedHolds(p, p.gate, SAFE, `phone ${theme} panned sign-in`);
        await pan(gate, false);
      }
    } finally {
      await gate.close();
    }
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "notes.json"), `${J(notes, null, 2)}\n`);
    await app.close();
  }
});

/**
 * In the page: where the overlays drawn over the wide frame stand, each put in as the app draws it and taken out again:
 * Places' drawer (`.pdr`, fixed), the review overlay (`.rvw .rvx`, fixed), the system modal's veil (`.dlw`, in the frame)
 * and the toasts' corner (`.u-toast-stack`, fixed). `kb`: with the keys up (`data-u-kb`), the foot's inset and the
 * pane's foot padding, put back after.
 */
const OVERLAYS = `(() => {
  const app = document.querySelector('.app.r27');
  const put = (html, host) => { const t = document.createElement('div'); t.innerHTML = html; const e = t.firstElementChild; host.append(e); return e; };
  const box = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
  const pdr = put('<div class="pdr"></div>', document.body);
  const rvw = put('<div class="rvw"><div class="rvx"></div></div>', document.body);
  const dlw = put('<div class="dlw"></div>', app);
  const toast = put('<div class="u-toast-stack"></div>', document.body);
  const ds = getComputedStyle(dlw);
  const out = { vw: innerWidth, vh: innerHeight, pdr: box(pdr), rvx: box(rvw.firstElementChild), dlw: [ds.paddingTop, ds.paddingRight, ds.paddingBottom, ds.paddingLeft].map(parseFloat), toastRight: Math.round(innerWidth - toast.getBoundingClientRect().right) };
  pdr.remove(); rvw.remove(); dlw.remove(); toast.remove();
  const root = document.documentElement, had = root.hasAttribute('data-u-kb');
  const probe = put('<div style="position:fixed;top:0;width:0;height:var(--u-safe-b);visibility:hidden"></div>', document.body);
  const main = document.querySelector('.app.r27:not(.phn) > .main');
  root.dataset.uKb = '';
  out.kb = { safeB: probe.getBoundingClientRect().height, mainPad: main ? parseFloat(getComputedStyle(main).paddingBottom) : null };
  if (!had) delete root.dataset.uKb;
  out.safeB = probe.getBoundingClientRect().height;
  probe.remove();
  return out;
})()`;

const IPAD = { top: 24, bottom: 20 };
/** Upright and on its side. */
const IPAD_SIZES = [
  { name: "portrait", width: 834, height: 1194 },
  { name: "landscape", width: 1194, height: 834 },
];
/**
 * A finger, and a keyboard's trackpad: Cross-Surface Parity's four iPad modes with the two sizes. A finger is touch
 * emulation and the coarse media; a trackpad is a browser launched with a pointer that hovers (`openApp({ hover })`,
 * Blink's own settings: CDP's emulated media does not move `any-pointer` / `any-hover` to fine), touch off.
 */
const IPAD_POINTERS = [
  { name: "coarse", touch: true, media: FINGER, said: "(any-pointer: coarse) and (any-hover: none)" },
  { name: "fine", touch: false, media: [], said: "(any-pointer: fine) and (any-hover: hover)" },
];
/**
 * In the page: the foot padding of each scroller on the screens that zero the pane's own (N2): the Board's tree, foot,
 * "N new" pill (its `bottom`) and inspector panes, the Wiki's list and page, an outcome's list and open task. Each at
 * rest and with the keys up (`data-u-kb`, put back after); null where the screen does not draw it.
 */
const PADS = `(() => {
  const at = (q, p) => { const e = document.querySelector(q); return e ? parseFloat(getComputedStyle(e)[p]) : null; };
  const read = () => ({
    tree: at('.app.r27 > .main.s10m .ab-tree', 'paddingBottom'), foot: at('.app.r27 > .main.s10m .ab-foot', 'paddingBottom'),
    newp: at('.app.r27 > .main.s10m .ab-newp', 'bottom'), ipane: at('.app.r27 > .main.s10m .ab-ipane', 'paddingBottom'),
    nav: at('.app.r27 > .main.wk .wk-app > .wk-nav', 'paddingBottom'), page: at('.app.r27 > .main.wk .wk-pane', 'paddingBottom'),
    ls: at('.app.r27 > .main.s10e.tko > .sp > .pn.ls', 'paddingBottom'), it: at('.app.r27 > .main.s10e.tko > .sp > .pn.it', 'paddingBottom'),
    sheetNav: at('.u-sheet.wk-pagesheet .wk-insheet .wk-nav', 'paddingBottom'),
  });
  const board = document.querySelector('.app.r27 > .main.s10m');
  const root = document.documentElement, had = root.hasAttribute('data-u-kb');
  const rest = read();
  root.dataset.uKb = '';
  const kb = read();
  if (!had) delete root.dataset.uKb;
  return { rest, kb, inspect: !!board?.classList.contains('ab-b'), compact: !!board?.classList.contains('compact') };
})()`;
/** The desktop's own foot padding of each (a board's tree: 8 in Inspect, 24 as the sheet under 860, else 16). */
const PAD_BASE = (p, k) => (k === "tree" ? (p.inspect ? 8 : p.compact ? 24 : 16) : { foot: 10, newp: 52, ipane: 20, nav: 16, page: 64, ls: 24, it: 24, sheetNav: 0 }[k]);
/** What keeps its own padding under the home indicator too: the Docs sheet's list scrolls in the sheet's body. */
const PAD_FLAT = new Set(["sheetNav"]);
/** A wiki page to open beside the list, long enough to scroll. */
const N2_DOC = "launch/checklist";
const N2_DOC_TITLE = "Launch checklist";
const N2_DOC_BODY = `# ${N2_DOC_TITLE}\n\n${Array.from({ length: 40 }, (_, i) => `- Step ${i + 1}: check the venue, the lights and the sound.`).join("\n")}`;

/** An ask long enough that its card offers Read it all, and its own screen scrolls. */
const READ_TITLE = "Book the photographer for the launch";
// An ask's context is at most 4000 characters (the hub refuses more): many short lines, each its own row, make it tall.
const READ_LONG = Array.from({ length: 60 }, (_, i) => `- Studio ${i + 1}: free on Saturday, held until Thursday.`).join("\n");

test("an iPad's status bar (the app, a Home Screen web app), upright and on its side, finger and trackpad: the wide frame and every head start under it, once", { skip: !process.env.CHROME && "CHROME is not set" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const notes = {};
  const n2Seen = new Set();
  // A failed run keeps what it measured (the 4-Layer audit reads it), as the phone's and the sideways runs do.
  try {
  for (const pointer of IPAD_POINTERS) {
    const app = await openApp({ width: 834, height: 1194, scale: DSF, hover: !pointer.touch, signal: t.signal });
    try {
      const project = app.world.projects[0];
      const thread = app.world.threads[0];
      const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
      // The ask read in full, raised in the thread as an agent would.
      assert.ok(READ_LONG.length < 4000, `the context fits the hub's 4000 characters (${READ_LONG.length})`);
      const ask = { thread, title: READ_TITLE, context: READ_LONG, attachments: [{ kind: "link", at: "https://example.com/studio", title: "The studio's page" }], parts: [{ kind: "approve", action: "Book the photographer", does: "Books her for Saturday.", where: "The studio", undo: "Cancel by Thursday." }] };
      let raised;
      try {
        raised = JSON.parse(execFileSync(HUB, ["cmd", "ask.raise", J(ask), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
      } catch (e) {
        raised = { ok: false, said: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 600) };
      }
      assert.ok(raised.ok !== false, `the ask is raised: ${J(raised).slice(0, 400)}`);
      // N2: a wiki page, and a task on the lean seed's outcome, each to open.
      const hub = (name, args) => {
        try {
          return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
        } catch (e) {
          return { ok: false, said: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 600) };
        }
      };
      const wrote = hub("wiki.write", { project, slug: N2_DOC, title: N2_DOC_TITLE, summary: "What is checked before the launch", body: N2_DOC_BODY, expected_version: 0, change_summary: "New page" });
      assert.ok(wrote.ok !== false && !wrote.error, `the wiki page is written: ${J(wrote).slice(0, 400)}`);
      const outcomes = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "outcome" }), "--data", app.hub]).toString()).result.map((x) => x.row);
      const outcome = outcomes.find((o) => o.title === "Companion app v1" && !o.parent);
      assert.ok(outcome, "the lean seed's outcome");
      const filed = hub("item.file", { project: outcome.project, outcome: outcome.id, title: "Pack the launch kit", closes_on: { kind: "manual" } });
      const task = filed.result?.output?.item;
      assert.ok(task, `the task is filed: ${J(filed).slice(0, 400)}`);
      const inspectBoard = `(() => { const s = [...document.querySelectorAll('.app.r27 > .main.s10m .ab-seg [data-slot=segmented-control-item]')].find((e) => e.textContent === 'Inspect'); s?.click(); return !!s; })()`;
      const n2Screens = [
        ["board", ["tree", "foot", "newp", "ipane"], async () => {
          await app.run(`(localStorage.removeItem('pill.board.layout'), true)`);
          await go({ project, screen: { kind: "board" } });
        }, `document.querySelectorAll('.app.r27 > .main.s10m .ab-log .ab-row').length > 0 && !!document.querySelector('.app.r27 > .main.s10m .ab-ipane')`],
        // Inspect: the tree's own 8px (a board under 860 is compact and has no Inspect).
        ["board-inspect", ["tree", "ipane"], async () => {
          if (!(await app.run(inspectBoard))) return false;
        }, `!!document.querySelector('.app.r27 > .main.s10m.ab-b .ab-ipane')`],
        ["wiki", ["page"], () => go({ project, screen: { kind: "wiki", slug: N2_DOC } }), `!!document.querySelector('.app.r27 > .main.wk .wk-pane .wk-read')`],
        // The Docs sheet (a narrow Wiki, upright): drawn in place inside `.main.wk`, its list keeps its 0.
        ["wiki-docs", ["sheetNav"], async () => {
          const opened = await app.run(`(() => { const b = document.querySelector('.app.r27 > .main.wk .wk-pages'); if (!b || !b.getClientRects().length) return false; b.click(); return true; })()`);
          if (!opened) return false;
        }, `!!document.querySelector('.u-sheet.wk-pagesheet .wk-insheet .wk-nav')`, async () => {
          await app.run(`(document.querySelector('.u-sheet.wk-pagesheet .u-sheet-x')?.click(), true)`);
          await app.until(`!document.querySelector('.u-sheet.wk-pagesheet')`, 10_000);
        }],
        ["outcome", ["it"], () => go({ project: outcome.project, screen: { kind: "outcome", id: outcome.id, item: task } }), `!!document.querySelector('.app.r27 > .main.s10e.tko > .sp > .pn.it .itm')`],
      ];
      const card = `[...document.querySelectorAll('article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${J(READ_TITLE)})`;
      const openReading = async () => {
        await go({ project, screen: { kind: "thread", id: thread } });
        await app.until(`(() => { const c = ${card}; if (c) c.scrollIntoView({ block: 'center' }); return !!c?.querySelector('.rdl .lk'); })()`, 20_000);
        await app.run(`(${card}.querySelector('.rdl .lk').click(), true)`);
        await app.until(`!!document.querySelector('.app.r27 > .main.akv .akb')`, 15_000);
      };
      const screens = [
        ["home", () => go({ project: null, screen: { kind: "none" } }), `!!document.querySelector('.app.r27 > .sh')`, HEADS.home],
        // A project's own screen: Hive's desk in the pane (`.main.dk`), which keeps the frame's foot padding.
        ["project", () => go({ project, screen: { kind: "none" } }), `!!document.querySelector('.app.r27 > .main.dk')`, [".app.r27 > .main.dk > .pgh", ".app.r27 > .main.dk > .mh", ".app.r27 > .main.dk"]],
        ["thread", () => go({ project, screen: { kind: "thread", id: thread } }), `!!document.querySelector('.app.r27 > .th > .thh')`, HEADS.thread],
        ["inbox", () => go({ project: null, screen: { kind: "needs" } }), `!!document.querySelector('.app.r27 > .main')`, HEADS.inbox],
        ["settings", () => go({ project: null, screen: { kind: "settings-page" } }), `!!document.querySelector('.app.r27 > .main .u-page > .u-bar, .app.r27 > .main .us-page')`, HEADS.settings],
        // An ask read in full, on its own screen, opened from its card.
        ["reading", openReading, `!!document.querySelector('.app.r27 > .main.akv')`, [".app.r27 > .main.akv > .akv-nav", ".app.r27 > .main.akv"]],
      ];
      for (const size of IPAD_SIZES) {
        await app.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: DSF, mobile: false });
        await app.send("Emulation.setTouchEmulationEnabled", pointer.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        for (const [mode, theme] of MODES) {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
          await app.send("Emulation.setEmulatedMedia", { features: pointer.media });
          assert.equal(await app.run(`matchMedia(${J(pointer.said)}).matches`), true, `ipad ${size.name} ${pointer.name}: the pointer is as said (${pointer.said})`);
          let sftSeen = 0;
          let mainSeen = 0;
          let cmpSeen = 0;
          for (const [name, open, ready, heads] of screens) {
            const tag = `ipad-${size.name}-${pointer.name}-${theme}-${name}`;
            await open();
            await app.until(ready, 15_000);
            // The same screen in a browser's tab (no inset), then as the app draws it (the status bar's 24px, the home
            // indicator's 20px).
            await insets(app, null);
            await sleep(350);
            const base = await app.run(MEASURE(heads));
            notes[`${tag}-tab`] = base;
            notes[`${tag}-via`] = await insets(app, IPAD);
            await sleep(350);
            const m = await app.run(MEASURE(heads));
            notes[tag] = m;
            if (SHOTS) await keep(app, tag);
            assert.ok(base && m, `${tag}: a head is drawn (${J({ base, m })})`);
            assert.ok(Math.abs(m.safeT - IPAD.top) <= 0.5, `${tag}: --u-safe-t is ${IPAD.top}px (${J(m)})`);
            assert.ok(base.app?.top === 0, `${tag}: in a tab the frame starts at the window's top (${J(base)})`);
            assert.ok(Math.abs(m.top - (base.top + IPAD.top)) <= 1, `${tag}: the head moves down by the status bar once, never twice (${J({ base, m })})`);
            assert.ok(Math.abs(m.ink - (base.ink + IPAD.top)) <= 1, `${tag}: its first control clears the status bar once (${J({ base, m })})`);
            assert.ok(m.app.top === 0 && m.app.bottom <= m.vh + 0.5, `${tag}: the frame still fills the window, no taller (${J(m)})`);
            // The screen's pane sits inside the frame, under the bar.
            const pane = m.pane;
            assert.ok(pane && pane.top >= IPAD.top - 0.5 && pane.bottom <= m.app.bottom + 0.5, `${tag}: the pane sits inside the frame, under the status bar (${J(m)})`);
            // The sidebar's foot: its box ends on the frame's foot with its own 8px under its controls, under the home
            // indicator's insets as in a tab: no ${IPAD.bottom}px void stacked under them (#37948). Its controls end 8px
            // above the frame's foot (the measures are whole pixels, so 1px either way).
            if (m.sft !== null) {
              sftSeen++;
              const gap = m.app.bottom - m.sft;
              assert.ok(m.sftBox && m.sftBox.padB === 8, `${tag}: the sidebar's foot keeps 8px under its controls, the home indicator's room not added (${J(m)})`);
              assert.ok(m.sftBox.bottom <= m.app.bottom && m.sftBox.bottom >= m.app.bottom - 1, `${tag}: the sidebar's foot ends on the frame's foot (${J(m)})`);
              assert.ok(m.sft <= m.app.bottom - 7, `${tag}: the sidebar's foot keeps its controls inside the frame (gap ${gap}: ${J(m)})`);
              if (base.sft !== null) assert.ok(Math.abs(gap - (base.app.bottom - base.sft)) <= 1, `${tag}: the foot's gap is the tab's, the insets add none (${J({ base, m })})`);
              assert.ok(gap <= 9, `${tag}: the sidebar's foot ends 8px above the frame's foot (gap ${gap}: ${J(m)})`);
            }
            // The pane's foot: a page that keeps the frame's 24px gets the home indicator's 20px on top of it, so Home's
            // composer and a page scrolled to its end clear it; one that pads itself (a board's 0) keeps its own.
            if (base.mainPad === 24) {
              mainSeen++;
              assert.equal(m.mainPad, 24 + IPAD.bottom, `${tag}: the pane's foot clears the home indicator (${J({ base, m })})`);
            }
            if (name === "project") assert.equal(base.mainPad, 24, `${tag}: a project's pane keeps the frame's 24px foot in a tab (${J(base)})`);
            if (m.mainCmp !== null) assert.ok(m.mainCmp <= m.app.bottom - IPAD.bottom + 0.5, `${tag}: the pane's composer ends above the home indicator (${J(m)})`);
            // Home's composer and a thread's (`.th > .cmp`): the box runs to the frame's foot, and its own foot padding
            // holds the home indicator's room, so what is in it (the field, its tools) ends above the indicator.
            if (m.cmp !== null && base.cmp !== null) {
              cmpSeen++;
              assert.equal(m.cmpPad, base.cmpPad + IPAD.bottom, `${tag}: the composer's foot grows by the home indicator, once (${J({ base, m })})`);
              assert.ok(m.cmp - m.cmpPad <= m.app.bottom - IPAD.bottom + 0.5, `${tag}: what the composer holds ends above the home indicator (${J(m)})`);
            }
            if (name === "inbox") {
              // The overlays over the frame: as a desktop draws them in a tab (no inset), and clear of the status bar and
              // the home indicator in the app; with the keys up the home indicator's room is gone on an iPad too.
              await insets(app, null);
              await sleep(150);
              const o0 = await app.run(OVERLAYS);
              await insets(app, IPAD);
              await sleep(150);
              const o = await app.run(OVERLAYS);
              notes[`${tag}-overlays-tab`] = o0;
              notes[`${tag}-overlays`] = o;
              assert.deepEqual([o0.pdr.top, o0.vh - o0.pdr.bottom, o0.vw - o0.pdr.right], [8, 8, 8], `${tag}: in a tab Places' drawer keeps its 8px (${J(o0)})`);
              assert.deepEqual([o0.rvx.top, o0.vh - o0.rvx.bottom], [24, 24], `${tag}: and the review overlay its 24px (${J(o0)})`);
              assert.deepEqual(o0.dlw, [32, 32, 32, 32], `${tag}: and the system modal its 32px (${J(o0)})`);
              assert.equal(o0.toastRight, 16, `${tag}: and the toasts their 16px corner (${J(o0)})`);
              assert.equal(o0.safeB, 0, `${tag}: no foot inset in a tab (${J(o0)})`);
              assert.ok(o.pdr.top >= IPAD.top && o.pdr.bottom <= o.vh - IPAD.bottom, `${tag}: Places' drawer clears the status bar and the home indicator (${J(o)})`);
              assert.ok(o.rvx.top >= IPAD.top + 12 && o.rvx.bottom <= o.vh - IPAD.bottom - 12, `${tag}: the review overlay clears both by 12px (${J(o)})`);
              assert.deepEqual(o.dlw, [IPAD.top + 12, 32, 32, 32], `${tag}: the system modal's veil clears the status bar (${J(o)})`);
              assert.equal(o.safeB, IPAD.bottom, `${tag}: the home indicator's ${IPAD.bottom}px at rest (${J(o)})`);
              assert.equal(o.kb.safeB, 0, `${tag}: with the keys up the home indicator's room is behind them (${J(o)})`);
              assert.equal(base.mainPad, 24, `${tag}: the Inbox's pane keeps the frame's 24px in a tab (${J(base)})`);
              assert.equal(o.kb.mainPad, 24, `${tag}: and with the keys up the pane's foot is its 24px again (${J(o)})`);
            }
          }
          // N2: the screens that scroll inside themselves. Each scroller's foot in a tab is the desktop's own; under the
          // home indicator it grows by its 20px, once; with the keys up it is the desktop's again.
          for (const [name, keys, open, ready, close] of n2Screens) {
            const tag = `ipad-${size.name}-${pointer.name}-${theme}-${name}`;
            await insets(app, null);
            if ((await open()) === false) {
              notes[`${tag}-skipped`] = name === "wiki-docs" ? "a wide Wiki keeps its list beside the page, no Docs sheet" : "a compact board has no Inspect";
              continue;
            }
            await app.until(ready, 15_000);
            await sleep(350);
            const base = await app.run(PADS);
            notes[`${tag}-tab`] = base;
            notes[`${tag}-via`] = await insets(app, IPAD);
            await sleep(350);
            const m = await app.run(PADS);
            notes[tag] = m;
            if (name === "wiki-docs") notes[`${tag}-in-place`] = await app.run(`!!document.querySelector('.app.r27 > .main.wk .u-sheet.wk-pagesheet')`);
            if (SHOTS) await keep(app, tag);
            // The list beside a page or a task, where the pane is wide enough to show it.
            const all = [...keys, ...{ wiki: ["nav"], outcome: ["ls"] }[name] ?? []];
            for (const k of all) {
              if (!keys.includes(k) && m.rest[k] === null) continue;
              const want = PAD_BASE(m, k);
              const grow = PAD_FLAT.has(k) ? 0 : IPAD.bottom;
              const at = `${tag} ${k}`;
              assert.equal(base.rest[k], want, `${at}: in a tab the desktop's ${want}px (${J(base)})`);
              assert.equal(m.rest[k], want + grow, `${at}: under the home indicator ${want}px + ${grow}px, once (${J({ base, m })})`);
              assert.equal(m.kb[k], want, `${at}: with the keys up the desktop's ${want}px again (${J(m)})`);
              assert.equal(base.kb[k], want, `${at}: and in a tab with the keys up (${J(base)})`);
              n2Seen.add(`${name}-${k}`);
            }
            if (close) await close();
          }
          // An Android tablet or foldable in the same frame (a finger, its 3-button bar or taskbar a 48px inset): the
          // foot keeps the inset under its 8px, its controls clear of the bar; the iPad's app and a Home Screen web app
          // (`ios`, `web`) keep 8px under the same inset.
          if (pointer.touch) {
            await go({ project: null, screen: { kind: "none" } });
            await app.until(`!!document.querySelector('.app.r27 > .sft')`, 15_000);
            const said = await app.run(`document.documentElement.dataset.uPlatform ?? null`);
            await insets(app, { top: IPAD.top, bottom: 48 });
            try {
              for (const kind of ["android", "ios", "web"]) {
                await app.run(`(document.documentElement.dataset.uPlatform = ${J(kind)}, true)`);
                await sleep(150);
                const a = await app.run(MEASURE(HEADS.home));
                const at = `ipad-${size.name}-${pointer.name}-${theme}-${kind}-nav48`;
                notes[at] = a;
                assert.ok(a.sftBox && a.sft !== null, `${at}: the sidebar's foot is drawn (${J(a)})`);
                assert.ok(a.sftBox.bottom <= a.app.bottom && a.sftBox.bottom >= a.app.bottom - 1, `${at}: the foot ends on the frame's foot (${J(a)})`);
                if (kind === "android") {
                  assert.equal(a.sftBox.padB, 8 + 48, `${at}: an Android tablet's foot keeps its 48px bar under its 8px (${J(a)})`);
                  assert.ok(a.sft <= a.app.bottom - 55, `${at}: its controls clear the navigation bar (${J(a)})`);
                } else assert.equal(a.sftBox.padB, 8, `${at}: an iPad's foot keeps 8px, the inset not added (${J(a)})`);
              }
            } finally {
              await app.run(said === null ? `(delete document.documentElement.dataset.uPlatform, true)` : `(document.documentElement.dataset.uPlatform = ${J(said)}, true)`);
            }
          }
          await insets(app, null);
          assert.ok(sftSeen > 0, `ipad ${size.name} ${pointer.name} ${theme}: the sidebar's foot was measured`);
          assert.ok(mainSeen > 0, `ipad ${size.name} ${pointer.name} ${theme}: a pane's foot was measured`);
          assert.ok(cmpSeen > 0, `ipad ${size.name} ${pointer.name} ${theme}: a composer was measured`);
        }
      }
      await insets(app, null);
    } finally {
      await app.close();
    }
  }
  // Every scroller was measured somewhere: the Inspect tree on a wide board, the Wiki's list and an outcome's list
  // beside the page or the task where the pane has room for both.
  for (const k of ["board-tree", "board-foot", "board-newp", "board-ipane", "board-inspect-tree", "board-inspect-ipane", "wiki-page", "wiki-nav", "wiki-docs-sheetNav", "outcome-it", "outcome-ls"]) assert.ok(n2Seen.has(k), `N2: ${k} was measured (${[...n2Seen].join(", ")})`);
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "notes-ipad.json"), `${J(notes, null, 2)}\n`);
  }
});

// ------------------------------------------------------------------ 5. a phone on its side

/**
 * An iPhone on its side (the Dynamic Island's 59px on one side, the same kept on the other, the home indicator's 21px),
 * and an Android phone's camera cutout on one side (48px) with its gesture bar. Neither is 600px narrow: under a finger
 * each is a phone by its screen's short side and draws the phone's frame, under a mouse the wide frame.
 */
const SIDEWAYS = [
  { name: "iphone", width: 844, height: 390, safe: { top: 0, right: 59, bottom: 21, left: 59 } },
  { name: "android", width: 851, height: 393, safe: { top: 0, right: 0, bottom: 16, left: 48 }, quick: true },
];
/** In the page: the wide frame's paddings, its rail, head, column, pane and handles, and every control a tap reaches. */
const SIDE = `(() => {
  const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity !== 0; };
  const box = (q) => { const e = document.querySelector(q); if (!e || !shown(e)) return null; const r = e.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), top: Math.round(r.top), height: Math.round(r.height) }; };
  const app = document.querySelector('.app.r27');
  const cs = getComputedStyle(app);
  // A control a tap reaches: drawn, and what the page hit-tests at its centre (one clipped by a scroller is not).
  const hit = [...app.querySelectorAll('button, a[href], input, textarea, select, [role=button], [role=separator], [tabindex="0"]')].filter(shown).filter((e) => {
    const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return false;
    const at = document.elementFromPoint(x, y);
    return !!at && (at === e || e.contains(at));
  }).map((e) => { const r = e.getBoundingClientRect(); return { what: (String(e.className || e.tagName).slice(0, 32) + ' ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24)).trim(), left: Math.round(r.left), right: Math.round(r.right) }; });
  return {
    vw: innerWidth, sw: document.documentElement.scrollWidth, phn: app.classList.contains('phn'), off: app.classList.contains('sb-off'),
    padL: parseFloat(cs.paddingLeft), padR: parseFloat(cs.paddingRight), gap: parseFloat(cs.getPropertyValue('--sb-gap')) || 0,
    rail: box('.app.r27 > .rail'), sh: box('.app.r27 > .sh'), col: box('.app.r27 > .col'), pane: box('.app.r27 > .th') ?? box('.app.r27 > .main'),
    split: box('.app.r27 > .sb-split'), pull: box('.app.r27 > .sb-pull'), dock: box('nav.u-dock'), hit,
  };
})()`;
/** Every control a tap reaches sits between the two insets: none under the notch, none past the window. */
function between(m, l, r, what) {
  const out = m.hit.filter((h) => h.left < l - 1 || h.right > m.vw - r + 1);
  assert.ok(m.hit.length > 0, `${what}: controls were measured`);
  assert.deepEqual(out, [], `${what}: every control between the ${l}px and ${r}px insets`);
  assert.ok(m.sw <= m.vw, `${what}: nothing runs past the window (${m.sw} > ${m.vw})`);
}

test("a phone on its side, Ink and Paper: under a finger the phone's frame and its dock keep out of the notch; under a mouse the wide frame keeps the rail, the pane's end and the sidebar's handles out (#24805 N5)", { skip: !process.env.CHROME && "CHROME is not set" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const notes = {};
  const near = (a, b, what, m) => assert.ok(Math.abs(a - b) <= 1, `${what}: ${a} is ${b} (${J(m)})`);
  try {
    for (const pointer of IPAD_POINTERS) {
      const app = await openApp({ width: 844, height: 390, scale: DSF, hover: !pointer.touch, signal: t.signal });
      try {
        const project = app.world.projects[0];
        const thread = app.world.threads[0];
        const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
        const toggle = () => app.run(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', ctrlKey: true, bubbles: true })), true)`);
        const OFF = `document.querySelector('.app.r27').classList.contains('sb-off')`;
        for (const dev of SIDEWAYS) {
          const { left: l, right: r } = dev.safe;
          // The screen is the phone's own (its short side is what makes a finger's window a phone, route.ts).
          await app.send("Emulation.setDeviceMetricsOverride", { width: dev.width, height: dev.height, deviceScaleFactor: DSF, mobile: pointer.touch, screenWidth: dev.width, screenHeight: dev.height });
          await app.send("Emulation.setTouchEmulationEnabled", pointer.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
          for (const [mode, theme] of dev.quick ? MODES.slice(0, 1) : MODES) {
            // Each run starts open at the window's default width: nothing kept from the last.
            await app.run(`(localStorage.removeItem('pill.sidebar.width.v1'), localStorage.removeItem('pill.sidebar.collapsed.v1'), true)`);
            await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
            await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
            await app.send("Emulation.setEmulatedMedia", { features: pointer.media });
            assert.equal(await app.run(`matchMedia(${J(pointer.said)}).matches`), true, `${dev.name} ${pointer.name}: the pointer is as said (${pointer.said})`);
            if (pointer.touch) {
              // A finger: the phone's frame. Home's drawer (its rail, rows and the dock) and a thread (its Back, turns and
              // composer), each in a browser's tab and then with the phone's insets.
              const phoneScreens = [
                ["home", () => go({ project: null, screen: { kind: "none" } }), `!!document.querySelector('.app.r27.phn.side > .col') && !!document.querySelector('nav.u-dock')`, 12],
                ["thread", () => go({ project, screen: { kind: "thread", id: thread } }), `!!document.querySelector('.app.r27.phn > .th > .thh')`, 0],
              ];
              for (const [name, open, ready, pad] of phoneScreens) {
                const tag = `sideways-${dev.name}-${pointer.name}-${theme}-${name}`;
                await open();
                await app.until(ready, 15_000);
                await insets(app, null);
                await sleep(350);
                const base = await app.run(SIDE);
                notes[`${tag}-tab`] = base;
                notes[`${tag}-via`] = await insets(app, dev.safe);
                await sleep(350);
                const m = await app.run(SIDE);
                notes[tag] = m;
                if (SHOTS) await keep(app, tag);
                assert.equal(base.phn, true, `${tag}: a finger on a phone's screen draws the phone's frame (${J(base)})`);
                assert.equal(m.phn, true, `${tag}: and with the insets (${J(m)})`);
                near(base.padL, pad, `${tag}: in a tab the frame keeps its own ${pad}px`, base);
                near(base.padR, pad, `${tag}: on both sides`, base);
                between(base, 0, 0, `${tag} in a tab`);
                near(m.padL, pad + l, `${tag}: the frame starts past the left inset`, m);
                near(m.padR, pad + r, `${tag}: and ends before the right inset`, m);
                between(m, l, r, tag);
                if (name === "home") {
                  assert.ok(base.dock && m.dock, `${tag}: the dock is drawn (${J(m)})`);
                  near(base.dock.left, 12, `${tag}: in a tab the dock 12px in`, base);
                  near(base.dock.right, base.vw - 12, `${tag}: on both sides`, base);
                  near(m.dock.left, Math.max(12, l), `${tag}: the dock past the left inset`, m);
                  near(m.dock.right, m.vw - Math.max(12, r), `${tag}: and before the right inset`, m);
                }
              }
              await insets(app, null);
              continue;
            }
            const screens = [
              ["thread", () => go({ project, screen: { kind: "thread", id: thread } }), `!!document.querySelector('.app.r27 > .th > .thh')`],
              ["inbox", () => go({ project: null, screen: { kind: "needs" } }), `!!document.querySelector('.app.r27 > .main')`],
            ];
            for (const folded of [false, true]) {
              if (folded) {
                await toggle();
                await app.until(`${OFF} && !!document.querySelector('.app.r27 > .sb-pull')`, 10_000);
              }
              for (const [name, open, ready] of folded ? screens.slice(0, 1) : screens) {
                const tag = `sideways-${dev.name}-${pointer.name}-${theme}-${name}${folded ? "-folded" : ""}`;
                await open();
                await app.until(ready, 15_000);
                // The same screen in a browser's tab (no inset), then as the phone draws it.
                await insets(app, null);
                await sleep(350);
                const base = await app.run(SIDE);
                notes[`${tag}-tab`] = base;
                notes[`${tag}-via`] = await insets(app, dev.safe);
                await sleep(350);
                const m = await app.run(SIDE);
                notes[tag] = m;
                if (SHOTS) await keep(app, tag);
                assert.equal(m.phn, false, `${tag}: a mouse's window on its side draws the wide frame`);
                assert.equal(m.off, folded, `${tag}: the column is ${folded ? "folded" : "open"}`);
                near(base.padL, folded ? (pointer.touch ? 44 : 16) : 0, `${tag}: in a tab the frame starts on the window's edge`, base);
                near(base.padR, 0, `${tag}: and ends on it`, base);
                between(base, 0, 0, `${tag} in a tab`);
                near(m.padR, r, `${tag}: the frame ends before the right inset`, m);
                near(m.pane.right, m.vw - r, `${tag}: the pane runs to the right inset, not under it`, m);
                near(m.pane.left, base.pane.left + l, `${tag}: the pane moves right by the left inset, once`, { base, m });
                between(m, l, r, tag);
                if (name === "inbox" && !folded) {
                  // What floats over the wide frame, with the phone's insets: 16px past each side's own (the review overlay's
                  // sides, the veil's, the toasts' corner), and Places' drawer past the right one; in a tab, the desktop's.
                  await insets(app, null);
                  await sleep(150);
                  const o0 = await app.run(OVERLAYS);
                  await insets(app, dev.safe);
                  await sleep(150);
                  const o = await app.run(OVERLAYS);
                  notes[`${tag}-overlays-tab`] = o0;
                  notes[`${tag}-overlays`] = o;
                  assert.deepEqual([o0.rvx.left, o0.vw - o0.rvx.right], [24, 24], `${tag}: in a tab the review overlay keeps its 24px sides (${J(o0)})`);
                  assert.deepEqual([o0.dlw[1], o0.dlw[3]], [32, 32], `${tag}: and the veil its 32px (${J(o0)})`);
                  assert.equal(o0.toastRight, 16, `${tag}: and the toasts their 16px corner (${J(o0)})`);
                  assert.equal(o0.vw - o0.pdr.right, 8, `${tag}: and Places' drawer its 8px (${J(o0)})`);
                  assert.ok(o.rvx.left >= l + 16 && o.vw - o.rvx.right >= r + 16, `${tag}: the review overlay 16px past each inset (${J(o)})`);
                  near(o.rvx.left, Math.max(24, l + 16), `${tag}: the review overlay's left from the left inset`, o);
                  near(o.vw - o.rvx.right, Math.max(24, r + 16), `${tag}: and its right from the right inset`, o);
                  assert.equal(o.dlw[1], Math.max(32, r + 16), `${tag}: the veil's right past the right inset (${J(o)})`);
                  assert.equal(o.dlw[3], Math.max(32, l + 16), `${tag}: and its left past the left inset (${J(o)})`);
                  assert.equal(o.toastRight, 16 + r, `${tag}: the toasts' corner 16px past the right inset (${J(o)})`);
                  assert.equal(o.vw - o.pdr.right, Math.max(8, r), `${tag}: Places' drawer past the right inset (${J(o)})`);
                }
                if (!folded) {
                  near(m.padL, l, `${tag}: the frame starts past the left inset`, m);
                  near(m.rail.left, l, `${tag}: the rail starts past the notch`, m);
                  near(m.sh.left, l, `${tag}: and the sidebar's head`, m);
                  near(m.col.width, base.col.width, `${tag}: the column keeps its width`, { base, m });
                  // The column's edge on the column's edge: a mouse's 12px strip centred on it, a finger's 20px ending
                  // where the pane starts.
                  if (pointer.touch) near(m.split.left + m.split.width, m.pane.left, `${tag}: a finger's edge ends where the pane starts`, m);
                  else near(m.split.left + m.split.width / 2, m.col.right, `${tag}: a mouse's edge centred on the column's`, m);
                  if (name === "thread") {
                    // End on the column's edge: the column at its widest, and the pane still keeps its 320px inside the
                    // frame, the notch's room each side counted (#24805 N5 P2-1); the edge still on the column's edge.
                    const key = (k) => app.run(`(() => { const s = document.querySelector('.app.r27 > .sb-split'); s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(k)}, bubbles: true, cancelable: true })); return true; })()`);
                    await key("End");
                    await sleep(350);
                    const e = await app.run(SIDE);
                    const max = await app.run(`+document.querySelector('.app.r27 > .sb-split').getAttribute('aria-valuemax')`);
                    notes[`${tag}-end`] = { ...e, max };
                    assert.ok(e.pane.width >= 320, `${tag} End: the pane keeps its 320px (${J(e)})`);
                    near(e.col.width, max, `${tag} End: the column at its widest, as the edge says`, e);
                    assert.ok(e.col.width > m.col.width, `${tag} End: wider than its default (${J({ m, e })})`);
                    near(e.pane.right, e.vw - r, `${tag} End: the pane still runs to the right inset`, e);
                    if (pointer.touch) near(e.split.left + e.split.width, e.pane.left, `${tag} End: a finger's edge ends where the pane starts`, e);
                    else near(e.split.left + e.split.width / 2, e.col.right, `${tag} End: a mouse's edge centred on the column's`, e);
                    between(e, l, r, `${tag} End`);
                    // 0 forgets the width: back to the window's default for what follows.
                    await key("0");
                    await app.until(`Math.round(document.querySelector('.app.r27 > .col').getBoundingClientRect().width) === ${m.col.width}`, 10_000);
                  }
                } else {
                  const strip = pointer.touch ? 44 : 12;
                  near(m.pull.left, l, `${tag}: the pull strip starts past the notch`, m);
                  near(m.pull.width, strip, `${tag}: at its ${strip}px`, m);
                  near(m.padL, (pointer.touch ? 44 : 16) + l, `${tag}: the pane past the strip and the notch`, m);
                  assert.ok(m.pane.left >= m.pull.left + m.pull.width - 0.5, `${tag}: no row's left edge under the strip (${J(m)})`);
                }
              }
            }
            // A pull let go opens the column with its edge under the pointer, past the notch as before it (the strip's
            // own left is where a pull is measured from). A mouse's: a finger's pull is the same pointer events.
            if (!pointer.touch) {
              const tag = `sideways-${dev.name}-${pointer.name}-${theme}-pull`;
              const p = await app.run(`(() => { const r = document.querySelector('.app.r27 > .sb-pull').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
              const gap = (await app.run(SIDE)).gap;
              const to = l + 52 + gap + 260;
              const mouse = (type, [x, y], buttons = 0) => app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
              await mouse("mouseMoved", p);
              await mouse("mousePressed", p, 1);
              for (let i = 1; i <= 8; i++) await mouse("mouseMoved", [p[0] + ((to - p[0]) * i) / 8, p[1]], 1);
              await mouse("mouseReleased", [to, p[1]]);
              await app.until(`!${OFF}`, 10_000);
              await sleep(350);
              const m = await app.run(SIDE);
              notes[tag] = { ...m, to };
              near(m.col.width, 260, `${tag}: the column opens as wide as pulled, the notch not counted`, m);
              near(m.col.right, to, `${tag}: its edge under the pointer where let go`, m);
              near(m.rail.left, l, `${tag}: the rail still past the notch`, m);
            }
            await insets(app, null);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "notes-sideways.json"), `${J(notes, null, 2)}\n`);
  }
});

// ------------------------------------------------------------------ 6. the In-app chat and a channel's chat (#36967)

/**
 * The In-app chat (`.main.iac > .iac-h`, `.iac-foot`) and a channel's conversation (`.main.s10k > .ccbar`), each on every
 * surface: a phone upright (59px / 34px) and on its side (59px each side, 21px foot) under a finger, an iPad upright and
 * on its side (24px / 20px) under a finger and a trackpad, and the desktop (no inset). Each bar is measured in a
 * browser's tab first and then with the device's insets: it moves down by the top inset exactly once and keeps its own
 * height (a second share would grow it by the inset, 118px on an iPhone); the foot clears the home indicator, and drops
 * its room under the keys (`data-u-kb`) and an iPad's Shortcuts Bar (`data-u-kb-bar`).
 */
const CHATS = [
  { name: "phone", pointer: "coarse", width: 390, height: 844, mobile: true, safe: { top: 59, right: 0, bottom: 34, left: 0 }, foot: { rest: 44, kb: 8, bar: null }, tab: 10, phn: true, chat: true },
  { name: "phone-landscape", pointer: "coarse", width: 844, height: 390, mobile: true, safe: { top: 0, right: 59, bottom: 21, left: 59 }, foot: { rest: 10, kb: 8, bar: null }, tab: 10, phn: true },
  { name: "tablet-portrait-coarse", pointer: "coarse", width: 834, height: 1194, mobile: false, safe: { top: 24, right: 0, bottom: 20, left: 0 }, foot: { rest: 38, kb: 18, bar: 18 }, tab: 18, chat: true },
  { name: "tablet-landscape-coarse", pointer: "coarse", width: 1194, height: 834, mobile: false, safe: { top: 24, right: 0, bottom: 20, left: 0 }, foot: { rest: 38, kb: 18, bar: 18 }, tab: 18 },
  { name: "tablet-portrait-fine", pointer: "fine", width: 834, height: 1194, mobile: false, safe: { top: 24, right: 0, bottom: 20, left: 0 }, foot: { rest: 38, kb: 18, bar: 18 }, tab: 18 },
  { name: "tablet-landscape-fine", pointer: "fine", width: 1194, height: 834, mobile: false, safe: { top: 24, right: 0, bottom: 20, left: 0 }, foot: { rest: 38, kb: 18, bar: 18 }, tab: 18 },
  { name: "desktop", pointer: "fine", width: 1440, height: 900, mobile: false, safe: null, foot: { rest: 18, kb: 18, bar: 18 }, tab: 18, chat: true },
];
/** The stand-in conversation the In-app chat draws (inAppData.ts `standIn`), its times from now. */
const IAC_FEED = (() => {
  const at = (min) => Date.now() - min * 60_000;
  return {
    rev: 3,
    thread: "thr_stand_in",
    messages: [
      { message_id: "m1", side: "out", text: "Can you move my 2pm with Tariq to Thursday afternoon?", at: at(9), read_at: at(8.5) },
      { message_id: "m2", side: "in", text: "Done. Moved to Thursday 15:00, and Tariq confirmed.", at: at(8) },
      { message_id: "m3", side: "out", text: "Send Sam 16:00 or 17:00 too", at: at(1) },
    ],
  };
})();
/**
 * In the page: a bar (the In-app chat's or a channel's), its box, padding and first control; the In-app foot's padding
 * at rest, with the keys up and with an iPad's Shortcuts Bar (each put on and taken off in the same read), its box;
 * every control of the bar and the foot with its sides; the frame's box; and the offline bar when it shows.
 */
const CHAT_MEASURE = (bar) => `(() => {
  const shown = (e) => { if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const head = document.querySelector(${J(bar)});
  if (!shown(head)) return null;
  const app = document.querySelector('.app.r27');
  const r = head.getBoundingClientRect();
  const controls = (root) => root ? [...root.querySelectorAll('h1, button, a, input, textarea, [role=button]')].filter(shown).map((e) => { const b = e.getBoundingClientRect(); return { what: (String(e.className || e.tagName).slice(0, 24) + ' ' + (e.getAttribute('aria-label') || '').slice(0, 24)).trim(), top: Math.round(b.top), left: Math.round(b.left), right: Math.round(b.right), bottom: Math.round(b.bottom) }; }) : [];
  const hc = controls(head);
  const foot = document.querySelector('.app.r27 > .main.iac .iac-foot');
  const root = document.documentElement;
  const padB = () => (shown(foot) ? parseFloat(getComputedStyle(foot).paddingBottom) : null);
  const was = { kb: root.hasAttribute('data-u-kb'), bar: root.hasAttribute('data-u-kb-bar') };
  delete root.dataset.uKb; delete root.dataset.uKbBar;
  const rest = padB();
  root.dataset.uKb = ''; const kb = padB(); delete root.dataset.uKb;
  root.dataset.uKbBar = ''; const kbBar = padB(); delete root.dataset.uKbBar;
  if (was.kb) root.dataset.uKb = ''; if (was.bar) root.dataset.uKbBar = '';
  const fb = shown(foot) ? foot.getBoundingClientRect() : null;
  const off = document.querySelector('.app.r27 > .main.iac > .sy-off');
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;height:var(--u-safe-t);width:0;visibility:hidden';
  document.body.append(probe);
  const safeT = probe.getBoundingClientRect().height;
  probe.remove();
  const ab = app.getBoundingClientRect();
  return {
    phn: app.classList.contains('phn'), safeT, vw: innerWidth, vh: innerHeight, sw: root.scrollWidth,
    top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), padTop: parseFloat(getComputedStyle(head).paddingTop), varT: getComputedStyle(head).getPropertyValue('--u-safe-t').trim(),
    ink: hc.length ? Math.min(...hc.map((c) => c.top)) : null, controls: hc,
    app: { top: Math.round(ab.top), bottom: Math.round(ab.bottom) },
    foot: fb && { top: Math.round(fb.top), bottom: Math.round(fb.bottom), rest, kb, kbBar, controls: controls(foot) },
    off: shown(off) ? (() => { const b = off.getBoundingClientRect(), s = getComputedStyle(off); return { top: Math.round(b.top), bottom: Math.round(b.bottom), row: s.gridRowStart, marginTop: parseFloat(s.marginTop) }; })() : null,
    vvTop: getComputedStyle(root).getPropertyValue('--vv-top').trim(), kbOn: root.hasAttribute('data-u-kb'),
  };
})()`;

test("the In-app chat and a channel's chat, Ink and Paper: each bar under the status bar once, the In-app foot over the home indicator, on a phone upright and on its side, an iPad (finger and trackpad) and the desktop (#36967)", { skip: !process.env.CHROME && "CHROME is not set", timeout: 900_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const notes = {};
  const near = (a, b, what, m) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= 1, `${what}: ${a} is ${b} (${J(m)})`);
  try {
    for (const pointer of IPAD_POINTERS) {
      const app = await openApp({ width: 834, height: 1194, scale: DSF, hover: !pointer.touch, plugins: true, signal: t.signal });
      try {
        const contacts = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "contact" }), "--data", app.hub]).toString()).result.map((x) => x.row);
        const noor = contacts.find((c) => c.name === "Noor");
        assert.ok(noor, "the demo's contact Noor");
        const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
        for (const dev of CHATS.filter((c) => c.pointer === pointer.name && (!ONLY || ONLY.has(c.name.split("-")[0])))) {
          await app.send("Emulation.setDeviceMetricsOverride", { width: dev.width, height: dev.height, deviceScaleFactor: DSF, mobile: dev.mobile, screenWidth: dev.width, screenHeight: dev.height });
          await app.send("Emulation.setTouchEmulationEnabled", pointer.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
          for (const [mode, theme] of MODES) {
            const tag = `${dev.name}-${theme}`;
            await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
            await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
            await app.send("Emulation.setEmulatedMedia", { features: pointer.media });
            assert.equal(await app.run(`matchMedia(${J(pointer.said)}).matches`), true, `${tag}: the pointer is as said (${pointer.said})`);
            const t = dev.safe?.top ?? 0;

            // ---- the In-app chat
            await app.run(`(__pill.inApp.standIn(${J({ feed: IAC_FEED })}), true)`);
            await go({ project: null, screen: { kind: "in-app" } });
            await app.until(`document.querySelectorAll('.app.r27 > .main.iac .iac-b').length >= 3 && !!document.querySelector('.app.r27 > .main.iac .iac-foot')`, 15_000);
            await insets(app, null);
            await sleep(350);
            const tab = await app.run(CHAT_MEASURE(".app.r27 > .main.iac > .iac-h"));
            notes[`${tag}-in-app-tab`] = tab;
            notes.via = { ...notes.via, [`${tag}-in-app`]: await insets(app, dev.safe) };
            await sleep(350);
            const m = await app.run(CHAT_MEASURE(".app.r27 > .main.iac > .iac-h"));
            notes[`${tag}-in-app`] = m;
            if (SHOTS) await keep(app, `${tag}-in-app`);
            assert.ok(tab && m, `${tag}: the In-app chat's bar is drawn (${J(m)})`);
            assert.equal(m.phn, !!dev.phn, `${tag}: the ${dev.phn ? "phone's" : "wide"} frame`);
            near(m.safeT, t, `${tag}: --u-safe-t`, m);
            // Once: down by the inset against the tab, its own height and padding unchanged.
            near(m.top - tab.top, t, `${tag} In-app: the bar moves down by the ${t}px inset once`, { tab, m });
            near(m.height, tab.height, `${tag} In-app: the bar keeps its height (no second share)`, { tab, m });
            near(m.padTop, tab.padTop, `${tag} In-app: the bar keeps its padding`, { tab, m });
            assert.ok(m.top >= t - 0.5 && m.top <= t + 16, `${tag} In-app: the bar starts under the ${t}px inset (${J(m)})`);
            assert.ok(m.ink !== null && m.ink >= t - 0.5 && m.ink <= t + 24, `${tag} In-app: its first control clears the status bar, with no second inset (${J(m)})`);
            if (dev.phn) assert.ok(m.controls.filter((c) => c.what.startsWith("u-ib")).every((c) => c.bottom - c.top >= 43.5), `${tag} In-app: the bar's buttons are 44px targets (${J(m.controls)})`);
            // The foot: in a tab its own room; with the insets over the home indicator; under the keys and the bar, dropped.
            assert.ok(tab.foot && m.foot, `${tag}: the In-app foot is drawn (${J(m)})`);
            near(tab.foot.rest, dev.tab, `${tag} In-app foot in a tab`, tab.foot);
            near(m.foot.rest, dev.foot.rest, `${tag} In-app foot over the home indicator`, m.foot);
            near(m.foot.kb, dev.foot.kb, `${tag} In-app foot with the keys up`, m.foot);
            if (dev.foot.bar !== null) near(m.foot.kbBar, dev.foot.bar, `${tag} In-app foot over an iPad's Shortcuts Bar`, m.foot);
            assert.ok(m.foot.bottom <= m.app.bottom + 0.5 && m.foot.bottom <= m.vh + 0.5, `${tag} In-app: the foot ends in the frame, on the screen (${J(m.foot)})`);
            // Upright and on an iPad, above the indicator; on its side a phone's thin indicator keeps the 10px alone (spec).
            if (dev.safe && dev.safe.top) assert.ok(m.foot.controls.every((c) => c.bottom <= m.vh - dev.safe.bottom + 0.5), `${tag} In-app: what the foot holds ends above the home indicator (${J(m.foot.controls)})`);
            if (dev.safe && (dev.safe.left || dev.safe.right)) {
              const out = [...m.controls, ...m.foot.controls].filter((c) => c.left < dev.safe.left - 1 || c.right > m.vw - dev.safe.right + 1);
              assert.deepEqual(out, [], `${tag} In-app: every control of the bar and the foot between the side insets`);
            }
            assert.ok(m.sw <= m.vw, `${tag} In-app: nothing runs past the window (${m.sw} > ${m.vw})`);
            // A phone upright with the keys up: the visual viewport panned 120px with 480px left, as viewport.ts writes it
            // (`pan`), and `data-u-kb` on. The frame follows the pan, the bar still under the inset once and its own
            // height, the foot standing on the keys (its 8px) inside the visible viewport; all of it taken off after.
            if (dev.name === "phone") {
              await pan(app, true);
              await app.run(`(document.documentElement.dataset.uKb = '', true)`);
              await sleep(350);
              const p = await app.run(CHAT_MEASURE(".app.r27 > .main.iac > .iac-h"));
              notes[`${tag}-in-app-panned`] = p;
              if (SHOTS) await keep(app, `${tag}-in-app-panned`);
              assert.ok(p && p.kbOn, `${tag} In-app panned: the keys are up (${J(p)})`);
              pannedHolds(p, p.app, dev.safe, `${tag} panned In-app`);
              near(p.top - m.top, 120, `${tag} In-app panned: the bar moves down by the pan alone`, { m, p });
              near(p.height, m.height, `${tag} In-app panned: the bar keeps its height (no second share)`, { m, p });
              assert.ok(p.foot, `${tag} In-app panned: the foot is drawn (${J(p)})`);
              near(p.foot.kb, dev.foot.kb, `${tag} In-app panned: the foot on the keys`, p.foot);
              assert.ok(p.foot.bottom <= 600.5 && p.foot.bottom >= 600 - 0.5 - 2, `${tag} In-app panned: the foot ends at the visible viewport's foot, over the keys (${J(p.foot)})`);
              assert.ok(p.sw <= p.vw, `${tag} In-app panned: nothing runs past the window (${p.sw} > ${p.vw})`);
              await app.run(`(delete document.documentElement.dataset.uKb, true)`);
              await pan(app, false);
              await sleep(250);
              const back = await app.run(CHAT_MEASURE(".app.r27 > .main.iac > .iac-h"));
              assert.ok(back && back.vvTop === "" && !back.kbOn, `${tag} In-app: the pan and the keys taken off (${J(back)})`);
              near(back.top, m.top, `${tag} In-app: the bar back where it was`, { m, back });
            }

            // The offline bar: in the pane's second row, under the bar, never pulled up over it.
            await app.run(`window.__pill.showSync(${J({ phase: "offline", initial: false })}).then(() => true)`);
            await app.until(`(() => { const e = document.querySelector('.app.r27 > .main.iac > .sy-off'); return !!e && !e.hidden; })()`, 5_000);
            await sleep(250);
            const o = await app.run(CHAT_MEASURE(".app.r27 > .main.iac > .iac-h"));
            notes[`${tag}-in-app-offline`] = o;
            if (SHOTS) await keep(app, `${tag}-in-app-offline`);
            assert.ok(o.off, `${tag} In-app offline: the strip shows (${J(o)})`);
            assert.equal(o.off.row, "2", `${tag} In-app offline: the pane's second row`);
            // Flush under the bar: never over it, and no gap between (the pane's own 12px gap is taken back).
            near(o.off.top, o.bottom, `${tag} In-app offline: flush under the bar`, o);
            near(o.top, m.top, `${tag} In-app offline: the bar stays put`, { o, m });
            await app.run(`window.__pill.showSync(null).then(() => true)`);
            await app.run(`(__pill.inApp.standIn(null), true)`);

            // ---- a channel's conversation (Noor's, on iMessage): `.main.s10k > .ccbar`
            if (dev.chat) {
              await go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: noor.id } });
              await app.until(`document.querySelector('.app.r27 > .main.s10k > .ccbar #cc-t')?.textContent === 'Noor'`, 20_000);
              await insets(app, null);
              await sleep(350);
              const ct = await app.run(CHAT_MEASURE(".app.r27 > .main.s10k > .ccbar"));
              notes[`${tag}-chat-tab`] = ct;
              await insets(app, dev.safe);
              await sleep(350);
              const c = await app.run(CHAT_MEASURE(".app.r27 > .main.s10k > .ccbar"));
              notes[`${tag}-chat`] = c;
              if (SHOTS) await keep(app, `${tag}-chat`);
              assert.ok(ct && c, `${tag}: the channel's bar is drawn (${J(c)})`);
              near(c.top - ct.top, t, `${tag} chat: the bar moves down by the ${t}px inset once`, { ct, c });
              near(c.height, ct.height, `${tag} chat: the bar keeps its height (no second share)`, { ct, c });
              assert.ok(c.ink !== null && c.ink >= t - 0.5 && c.ink <= t + 24, `${tag} chat: its first control clears the status bar, with no second inset (${J(c)})`);
            }
            await insets(app, null);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "notes-in-app.json"), `${J(notes, null, 2)}\n`);
  }
});
