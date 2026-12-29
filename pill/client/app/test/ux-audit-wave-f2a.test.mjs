// UI/UX Audit Wave F2a, read from the source (no browser): a phone on its side is the phone's frame, decided from the
// screen's short side and kept out of the notch (UX-01), a running
// command in a thread with a composer draws no second Stop (UX-30), and an inline toast's action and Close stand 12px
// apart under a finger on the desk's frame too (m-1). The browser's proof is ux-audit-wave-f2a-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (p) => readFileSync(resolve(SRC, p), "utf8");
/** A stylesheet with its comments out, so a rule is matched only where it is in force. */
const css = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, "");
const { isMobileViewport } = await load("thread/deskState", { "../shell/refusals": "const plainWords = (r, f) => String(r || f);" });

/** `phone()` as route.ts decides it: the window's width (`(max-width: 600px)`), the pointer, and the screen's sides. */
const phoneAt = ({ width, coarse, screenW, screenH }) => isMobileViewport({ phone: width <= 600, coarse, screenW, screenH });

test("UX-01: route.ts decides phone() as isMobileViewport does: the width, or a finger on a screen with a phone's short side", () => {
  const route = read("route.ts");
  assert.match(route, /import \{ isMobileViewport \} from "\.\/thread\/deskState";/);
  assert.ok(route.includes('const NARROW = window.matchMedia("(max-width: 600px)");'), "the width");
  assert.ok(route.includes('const COARSE = window.matchMedia("(pointer: coarse)");'), "the pointer");
  assert.match(route, /isMobileViewport\(\{ phone: NARROW\.matches, coarse: COARSE\.matches, screenW: window\.screen\?\.width \?\? 0, screenH: window\.screen\?\.height \?\? 0 \}\)/, "the screen's sides");
  for (const on of ['NARROW.addEventListener("change", turned)', 'COARSE.addEventListener("change", turned)', 'window.addEventListener("resize", turned)', 'window.addEventListener("orientationchange", turned)']) assert.ok(route.includes(on), `followed: ${on}`);
  // Never the window's height: an Android keyboard shrinks the window (`interactive-widget=resizes-content`).
  assert.doesNotMatch(route, /max-height/, "no window height read");
});

test("UX-01: which windows are a phone (the screen's short side, never the window's height)", () => {
  const cases = [
    [{ width: 844, height: 390, coarse: true, screenW: 844, screenH: 390 }, true, "a phone on its side"],
    [{ width: 851, height: 393, coarse: true, screenW: 851, screenH: 393 }, true, "an Android phone on its side"],
    [{ width: 390, height: 844, coarse: true, screenW: 390, screenH: 844 }, true, "a phone upright"],
    [{ width: 844, height: 390, coarse: false, screenW: 844, screenH: 390 }, false, "a mouse's short window keeps the desk"],
    [{ width: 1280, height: 420, coarse: true, screenW: 1280, screenH: 800 }, false, "an Android tablet on its side, keyboard up"],
    [{ width: 840, height: 330, coarse: true, screenW: 840, screenH: 673 }, false, "an unfolded foldable, keyboard up"],
    [{ width: 744, height: 1133, coarse: true, screenW: 744, screenH: 1133 }, false, "an iPad mini upright"],
    [{ width: 834, height: 1194, coarse: true, screenW: 834, screenH: 1194 }, false, "an iPad upright"],
    [{ width: 1194, height: 834, coarse: true, screenW: 1194, screenH: 834 }, false, "an iPad on its side"],
    [{ width: 600, height: 900, coarse: false, screenW: 1440, screenH: 900 }, true, "a window 600px wide, any pointer"],
    [{ width: 1440, height: 900, coarse: false, screenW: 1440, screenH: 900 }, false, "the desktop"],
    [{ width: 844, height: 390, coarse: true, screenW: 0, screenH: 0 }, false, "no screen to read"],
  ];
  for (const [w, want, what] of cases) assert.equal(phoneAt(w), want, `${what} (${w.width}×${w.height} window, ${w.screenW}×${w.screenH} screen, ${w.coarse ? "coarse" : "fine"})`);
});

test("UX-01: the phone's frame is the window's width from sidebar-ux.css, board9c.css untouched; frame.ts says the switch", () => {
  const ux = css("design/sidebar-ux.css");
  assert.ok(ux.includes(".bd .app.r27.phn{box-sizing:border-box;max-width:none;width:100%}"), "the frame as wide as the window");
  const board = read("design/board9c.css");
  assert.ok(board.includes("@media (max-width:600px){.phn{max-width:none;width:100%}}"), "board9c's own rule as it was");
  assert.doesNotMatch(board, /max-height:500px|pointer:coarse\) and/, "no F2a edit in the generated board");
  const frame = read("kit/frame.ts");
  assert.match(frame, /createEffect\(phone,/, "watchFrame follows phone()");
  assert.match(frame, /a finger on a screen whose short side is a phone's/, "its comment names the screen's short side");
});

test("UX-01: a short phone window with the Terminal open keeps the composer on screen (sidebar-ux.css, outside board9c's @scope)", () => {
  const ux = css("design/sidebar-ux.css");
  assert.match(ux, /@media \(max-height:500px\)\{\s*\.bd \.app\.r27\.phn>\.th>\.term\{min-height:120px;margin-bottom:0\}\s*\.bd \.app\.r27\.phn>\.th>\.term~\.cmp\{padding-top:4px;padding-bottom:0\}\s*\}/);
  assert.doesNotMatch(ux, /@scope\s*\(/, "sidebar-ux.css reaches inside the thread");
  assert.match(read("design/board9c.css"), /@scope \(\.bd\) to \(\.th,/, "board9c's rules stop at the thread");
});

test("UX-01: a phone on its side keeps the short window's composer foot and holds a long menu to the window", () => {
  const ux = css("design/sidebar-ux.css");
  assert.match(ux, /@media \(max-height:500px\) and \(orientation:landscape\)\{\s*\.bd \.app\.r27\.phn>\.th>\.cmp\{padding-bottom:var\(--u-gutter,16px\)\}\s*\}/, "the gutter alone under the composer");
  assert.ok(ux.includes('.bd .app.r27.phn .upop[role=menu]:not(.pksh, .u-menu-sheet, [data-presentation="sheet"]){max-height:var(--u-pop-room,calc(var(--app-h,100dvh) - 16px));overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}'), "a long menu held to the room its placement leaves, scrolling inside itself; a phone's sheets keep their own");
});

test("UX-01: the test browser's emulated screen is the emulated window's, as a device's is (browser.mjs asSent)", async () => {
  const { asSent } = await import("./browser.mjs");
  const M = "Emulation.setDeviceMetricsOverride";
  assert.deepEqual(asSent(M, { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false }), { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false, screenWidth: 834, screenHeight: 1194 });
  assert.deepEqual(asSent(M, { width: 1280, height: 420, deviceScaleFactor: 0, mobile: true, screenWidth: 1280, screenHeight: 800 }), { width: 1280, height: 420, deviceScaleFactor: 0, mobile: true, screenWidth: 1280, screenHeight: 800 }, "a screen named is kept");
  const other = { format: "png" };
  assert.equal(asSent("Page.captureScreenshot", other), other);
});

test("UX-01: a phone on its side keeps its frame and its dock out of the notch (#24805 N5); upright both insets are 0", () => {
  const ux = css("design/sidebar-ux.css");
  assert.ok(ux.includes(".bd .app.r27.phn.side{padding-left:calc(12px + var(--u-safe-l));padding-right:calc(12px + var(--u-safe-r))}"), "the drawer 12px past each inset");
  assert.ok(ux.includes(".bd .app.r27.phn.phn:not(.side){padding-left:var(--u-safe-l);padding-right:var(--u-safe-r)}"), "a screen on each inset");
  const dock = css("shell/dock.css");
  assert.match(dock, /inset: auto max\(12px, var\(--u-safe-r, 0px\)\) max\(10px, var\(--u-safe-b, 0px\)\) max\(12px, var\(--u-safe-l, 0px\)\);/, "the dock 12px in, or past the cutout");
  const unified = css("design/unified.css");
  assert.match(unified, /--u-safe-l: env\(safe-area-inset-left, 0px\);/);
  assert.match(unified, /--u-safe-r: env\(safe-area-inset-right, 0px\);/);
});

test("UX-30: the live strip's Stop beside a running command is only where the thread has no composer", () => {
  const src = read("thread/Thread.tsx");
  const start = src.indexOf('<div class="arun">');
  assert.ok(start > 0, "the live strip's action row");
  const end = src.indexOf("</div>", start);
  const arun = src.slice(start, end);
  const gate = arun.indexOf("when={props.stop}");
  const button = arun.indexOf("<button");
  assert.ok(gate > 0 && button > gate, "its button sits under <Show when={props.stop}>");
  assert.equal((arun.match(/<button/g) ?? []).length, 1, "one button in the row");
  // Stopped from the composer: words, quiet, a status and no second button.
  assert.match(arun, /fallback=\{\s*<Show when=\{props\.stopping\}>\s*<span class="q" role="status">\s*\{t\("thread\.pane\.stopping"\)\}\s*<\/span>/);
  // The Live strip is given `stop` as "no composer".
  assert.match(src, /<Live [^>]*stop=\{!messageable\(\)\}/);
});

test("m-1: an inline toast's action and Close stand 12px apart under a finger or where nothing hovers", () => {
  const css = read("kit/toast-rich.css");
  const at = css.indexOf("@media (any-hover: none), (pointer: coarse) {");
  assert.ok(at >= 0, "the finger block");
  // The block's body: up to the brace that closes it.
  let depth = 0;
  let end = at;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const block = css.slice(at, end);
  assert.match(block, /\.u-toasts \.u-toast-right \{\s*gap: 12px;\s*\}/);
  // Outside it the desk's mouse keeps unified.css's 6px: nothing here sets the gap unconditionally.
  const outside = css.slice(0, at) + css.slice(end);
  assert.doesNotMatch(outside.replace(/html\[data-u-at="phone"\][^{]*\{[^}]*\}/g, ""), /\.u-toast-right\s*\{[^}]*gap/);
  assert.match(read("design/unified.css"), /\.u-toast-right \{\s*display: flex;\s*flex: none;\s*align-items: center;\s*gap: 6px;/);
});
