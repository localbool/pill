// The desktop companion's pure half (`shell/desktopCompanion.ts`): the bridge found only where the shell offers it,
// accelerators read and written one way, the checks the shell makes (`pill/desktop/src/hotkey.rs`, the same lists),
// the recorder's reading of key presses, the keycaps and the rows' tokens. Off by default is the shell's (`tray.rs`).
//
//   node --test src/shell/desktopCompanion.test.mjs      (in pill/client/app, after `npm ci`)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "../../test/ts.mjs";

const C = await load("shell/desktopCompanion");
const press = (code, over = {}) => ({ code, key: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });
const fakeApi = () => Object.fromEntries(["getState", "setTray", "setCloseToTray", "setHotkey", "setRecording", "openSystemSettings", "setStatus", "openMain", "hide", "quit", "onState", "onFocusComposer", "onNavigate"].map((m) => [m, () => Promise.resolve()]));

test("companionApi: the shell's companion, else nothing (web, PWA, phones, an older shell)", () => {
  assert.equal(C.companionApi({}), null);
  assert.equal(C.companionApi(null), null);
  assert.equal(C.companionApi({ __PILL_DESKTOP__: { version: 1 } }), null, "a shell with no companion");
  assert.equal(C.companionApi({ __PILL_DESKTOP__: { companion: { getState: () => 1 } } }), null, "one missing methods");
  const api = fakeApi();
  assert.equal(C.companionApi({ __PILL_DESKTOP__: { companion: api } }), api);
  // A stand-in for the screenshots only under a test harness.
  assert.equal(C.companionApi({ __PILL_TEST_COMPANION__: api }), null);
  assert.equal(C.companionApi({ __PILL_TEST__: true, __PILL_TEST_COMPANION__: api }), api);
  const throwing = Object.defineProperty({}, "__PILL_DESKTOP__", { get() { throw new Error("x"); } });
  assert.equal(C.companionApi(throwing), null);
});

test("accelerators are written one way (as hotkey.rs writes them)", () => {
  const canon = (s) => { const a = C.parseAccelerator(s); return C.isProblem(a) ? a.code : C.canonical(a); };
  assert.equal(canon("CommandOrControl+Shift+P"), "CommandOrControl+Shift+P");
  assert.equal(canon("shift+cmd+p"), "CommandOrControl+Shift+P");
  assert.equal(canon("Option+Space"), "Alt+Space");
  assert.equal(canon(" alt + spacebar "), "Alt+Space");
  assert.equal(canon("Alt+Ctrl+K"), "Ctrl+Alt+K");
  assert.equal(canon("Meta+Shift+ArrowUp"), "Shift+Super+Up");
  assert.equal(canon("Ctrl+Alt+-"), "Ctrl+Alt+Minus");
  assert.equal(canon("f5"), "F5");
  assert.equal(canon(""), "empty");
  assert.equal(canon("Ctrl+Alt"), "no_key");
  assert.equal(canon("Ctrl+A+B"), "invalid");
  assert.equal(canon("Ctrl++A"), "invalid");
  assert.equal(canon("Ctrl+F13"), "invalid");
  assert.equal(canon("Ctrl+".repeat(20)), "invalid");
});

test("checks: a key needs Command, Control, Alt or Super, but a bare F-key; Shift alone is not enough", () => {
  for (const p of ["macos", "linux", "windows"]) {
    assert.deepEqual(C.validateAccelerator("K", p), { code: "needs_modifier" });
    assert.deepEqual(C.validateAccelerator("Shift+K", p), { code: "needs_modifier" });
    assert.equal(C.isProblem(C.validateAccelerator("F9", p)), false);
    assert.equal(C.isProblem(C.validateAccelerator(C.recommendedFor(p), p)), false, "the recommended default is on no reserved list");
  }
});

test("checks: what each system keeps is a conflict with its owner, the exact chord alone", () => {
  assert.deepEqual(C.validateAccelerator("CommandOrControl+Space", "macos"), { code: "reserved", owner: "Spotlight" });
  assert.deepEqual(C.validateAccelerator("Super+Space", "macos"), { code: "reserved", owner: "Spotlight" });
  assert.deepEqual(C.validateAccelerator("Ctrl+Space", "macos"), { code: "reserved", owner: "Input Sources" });
  assert.deepEqual(C.validateAccelerator("Cmd+Shift+4", "macos"), { code: "reserved", owner: "Screenshot" });
  assert.equal(C.isProblem(C.validateAccelerator("Cmd+Shift+Space", "macos")), false);
  assert.equal(C.isProblem(C.validateAccelerator("Alt+Tab", "macos")), false);
  for (const p of ["linux", "windows"]) {
    assert.deepEqual(C.validateAccelerator("Alt+Tab", p), { code: "reserved", owner: "Window Switcher" });
    assert.deepEqual(C.validateAccelerator("Alt+F4", p), { code: "reserved", owner: "Close Window" });
    assert.deepEqual(C.validateAccelerator("Ctrl+Alt+Delete", p), { code: "reserved", owner: "System" });
    assert.deepEqual(C.validateAccelerator("CommandOrControl+C", p), { code: "reserved", owner: "Copy" });
    assert.equal(C.isProblem(C.validateAccelerator("CommandOrControl+Space", p)), false);
  }
});

test("the reserved lists are hotkey.rs's, owner for owner", () => {
  const rust = readFileSync(new URL("../../../../desktop/src/hotkey.rs", import.meta.url), "utf8");
  const owners = (list) => [...rust.slice(rust.indexOf(list)).split("];")[0].matchAll(/"([^"]+)"\),/g)].map((m) => m[1]);
  const ts = readFileSync(new URL("./desktopCompanion.ts", import.meta.url), "utf8");
  const tsOwners = (list) => [...ts.slice(ts.indexOf(list)).split("];")[0].matchAll(/"([^"]+)"\],/g)].map((m) => m[1]);
  assert.deepEqual(tsOwners("const MAC_RESERVED"), owners("const MAC_RESERVED"));
  assert.deepEqual(tsOwners("const OTHER_RESERVED"), owners("const OTHER_RESERVED"));
  assert.ok(owners("const MAC_RESERVED").includes("Spotlight"));
});

test("the recorder: modifiers alone are held, Escape cancels, a key finishes, checked as the shell checks", () => {
  assert.deepEqual(C.recordPress(press("Escape"), "macos"), { kind: "cancel" });
  assert.equal(C.recordPress(press("AltLeft", { key: "Alt", altKey: true }), "macos").kind, "held");
  assert.equal(C.recordPress(press("MetaRight", { key: "Meta", metaKey: true }), "macos").mods.cmdOrCtrl, true);
  assert.deepEqual(C.recordPress(press("Space", { altKey: true }), "macos"), { kind: "done", accelerator: "Alt+Space", problem: null });
  assert.deepEqual(C.recordPress(press("Space", { metaKey: true }), "macos"), { kind: "done", accelerator: "CommandOrControl+Space", problem: { code: "reserved", owner: "Spotlight" } });
  assert.deepEqual(C.recordPress(press("KeyK", { ctrlKey: true, altKey: true, key: "˚" }), "linux"), { kind: "done", accelerator: "Ctrl+Alt+K", problem: null }, "by where the key is, not what it types");
  assert.deepEqual(C.recordPress(press("KeyP", { metaKey: true, shiftKey: true }), "linux"), { kind: "done", accelerator: "Shift+Super+P", problem: null });
  assert.deepEqual(C.recordPress(press("KeyP"), "linux"), { kind: "done", accelerator: "P", problem: { code: "needs_modifier" } });
  assert.deepEqual(C.recordPress(press("Escape", { altKey: true }), "macos"), { kind: "ignored" }, "Escape with a modifier is no cancel nor a shortcut");
  assert.deepEqual(C.recordPress(press("NumpadEnter", { altKey: true }), "macos"), { kind: "ignored" });
  assert.equal(C.keyOfCode("Digit7"), "7");
  assert.equal(C.keyOfCode("F12"), "F12");
  assert.equal(C.keyOfCode("F13"), null);
});

test("keycaps: the system's symbols in its order on a Mac, names elsewhere", () => {
  assert.deepEqual(C.acceleratorCaps("Alt+Space", "macos"), ["⌥", "Space"]);
  assert.deepEqual(C.acceleratorCaps("CommandOrControl+Ctrl+Alt+Shift+K", "macos"), ["⌃", "⌥", "⇧", "⌘", "K"]);
  assert.deepEqual(C.acceleratorCaps("CommandOrControl+Shift+Up", "linux"), ["Ctrl", "Shift", "↑"]);
  assert.deepEqual(C.acceleratorCaps("Shift+Super+P", "windows"), ["Shift", "Super", "P"]);
  assert.deepEqual(C.acceleratorCaps(null, "macos"), []);
  assert.deepEqual(C.acceleratorCaps("Ctrl+", "macos"), []);
});

test("words: said only when something needs saying, never a mid-dot", () => {
  const st = (over) => ({ platform: "macos", hotkey_supported: true, tray_enabled: false, close_to_tray: true, hotkey_enabled: false, hotkey_accelerator: null, hotkey_action: "quick_capture", tray_active: false, hotkey: { state: "off" }, recording: false, ...over });
  // Menu bar: nothing when off or shown; why, when on and not shown.
  assert.equal(C.trayWords(st({})), "");
  assert.equal(C.trayWords(st({ tray_enabled: true, tray_active: true })), "");
  assert.equal(C.trayWords(st({ tray_enabled: true, tray_active: true, close_to_tray: false })), "");
  assert.equal(C.trayWords(st({ tray_enabled: true })), "Tray unavailable");
  assert.equal(C.trayWords(st({ tray_enabled: true, tray_reason: "no_tray_host" })), "No tray host");
  // Turned off because its icon could not be made (at launch, or as it was turned on): said, plainly (no mid-dot).
  assert.equal(C.trayWords(st({ tray_reason: "failed" })), "Tray unavailable");
  assert.equal(C.trayWords(st({ tray_reason: "no_tray_host" })), "", "off by choice: nothing to say");
  assert.equal(C.trayWords(st({ tray_enabled: true, tray_reason: "failed" })), "Tray unavailable");
  // ⌥Space on a Mac; never Alt+Space where it is the window menu.
  assert.equal(C.recommendedFor("macos"), "Alt+Space");
  assert.equal(C.recommendedFor("linux"), "Ctrl+Alt+Space");
  assert.equal(C.recommendedFor("windows"), "Ctrl+Alt+Space");
  assert.equal(C.statusWords(st({})), "Off");
  assert.equal(C.statusWords(st({ hotkey_enabled: true, hotkey_accelerator: "Alt+Space", hotkey: { state: "active" } })), "Active");
  assert.equal(C.statusWords(st({ hotkey: { state: "paused" } })), "Paused");
  assert.equal(C.statusWords(st({ hotkey: { state: "conflict", owner: "Spotlight" } })), "Conflict: Spotlight");
  assert.equal(C.statusWords(st({ hotkey: { state: "conflict", owner: null } })), "Conflict: Another app");
  assert.equal(C.statusWords(st({ hotkey: { state: "unsupported", reason: "wayland" } })), "Unsupported: Wayland");
  assert.equal(C.statusWords(st({ hotkey: { state: "unsupported", reason: "elsewhere" } })), "Unsupported");
  assert.equal(C.statusWords(st({ hotkey: { state: "unsupported", reason: "windows" } })), "Unsupported: Windows");
  assert.equal(C.statusWords(st({ hotkey: { state: "unsupported", reason: "no_display" } })), "Unsupported: No display");
  assert.equal(C.statusWords(st({ hotkey: { state: "unsupported", reason: "no_x11" } })), "Unsupported: No X11");
  // Tokens, not prose: no mid-dot, no "Used by …", no "Unsupported on/here".
  for (const h of [
    { state: "conflict", owner: "Spotlight" },
    { state: "conflict", owner: null },
    ...["wayland", "windows", "no_display", "no_x11", "elsewhere"].map((reason) => ({ state: "unsupported", reason })),
  ]) {
    const w = C.statusWords(st({ hotkey: h }));
    assert.ok(!/·|Used by|Unsupported (on|here)/.test(w), `prose status: ${w}`);
  }
  assert.equal(C.statusWords(st({ hotkey: { state: "invalid", problem: { code: "empty" } } })), "Not set");
  assert.equal(C.problemWords({ code: "reserved", owner: "Spotlight" }), "Conflict: Spotlight");
  assert.equal(C.statusIsFault({ state: "conflict", owner: "Spotlight" }), true);
  assert.equal(C.statusIsFault({ state: "invalid", problem: { code: "empty" } }), false);
  // Global shortcut: nothing when off, active or paused (the keys' row says the rest); why it cannot work, else.
  assert.equal(C.shortcutLine(st({})), "");
  assert.equal(C.shortcutLine(st({ hotkey_enabled: true, hotkey_accelerator: "Alt+Space", hotkey: { state: "active" } })), "");
  assert.equal(C.shortcutLine(st({ hotkey_enabled: true, hotkey: { state: "paused" } })), "");
  assert.equal(C.shortcutLine(st({ hotkey_enabled: true, hotkey: { state: "conflict", owner: "Spotlight" } })), "", "said on the keys' row");
  assert.equal(C.shortcutLine(st({ hotkey_supported: false })), "Unsupported");
  assert.equal(C.shortcutLine(st({ hotkey_supported: false, hotkey: { state: "unsupported", reason: "wayland" } })), "Unsupported: Wayland");
  assert.equal(C.shortcutLine(st({ hotkey_enabled: true, hotkey: { state: "error" } })), "Not registered");
  // macOS 15.0–15.1 refuses keys with neither ⌘ nor ⌃: the keys' row says so, the switch's line does not again.
  const needsMod = { state: "error", reason: "macos_modifier_required" };
  assert.equal(C.statusWords(st({ hotkey_enabled: true, hotkey: needsMod })), "Requires ⌘ or ⌃");
  assert.equal(C.shortcutLine(st({ hotkey_enabled: true, hotkey: needsMod })), "", "said on the keys' row alone");
  assert.equal(C.needsMacModifier(needsMod), true);
  assert.equal(C.needsMacModifier({ state: "error", reason: "RegisterEventHotKey -50" }), false);
  assert.equal(C.needsMacModifier({ state: "conflict", owner: null }), false);
  assert.equal(C.statusIsFault(needsMod), true, "drawn in the fault colour");
  assert.equal(C.statusWords(st({ hotkey: { state: "error", reason: "RegisterEventHotKey -50" } })), "Not registered");
  const every = [
    ...["empty", "no_key", "needs_modifier", "invalid"].map((code) => C.problemWords({ code })),
    C.problemWords({ code: "reserved", owner: "Spotlight" }),
    ...[{ state: "off" }, { state: "active" }, { state: "paused" }, { state: "conflict", owner: null }, { state: "unsupported", reason: "no_x11" }, { state: "error" }].map((hotkey) => C.statusWords(st({ hotkey }))),
    C.trayWords(st({ tray_enabled: true })),
    C.trayWords(st({ tray_reason: "failed" })),
    C.statusWords(st({ hotkey: { state: "error", reason: "macos_modifier_required" } })),
    C.shortcutLine(st({ hotkey_supported: false })),
  ];
  for (const w of every) {
    assert.doesNotMatch(w, /\u00b7/, `no mid-dot: ${w}`);
    assert.doesNotMatch(w, /\.\s*$|\bis\b|\bwill\b/, w);
  }
});

test("shouldMountTray: the popover only at #/tray and only in its own window", () => {
  assert.equal(C.shouldMountTray("#/tray", { isTray: true }), true);
  assert.equal(C.shouldMountTray("#/tray?x=1", { isTray: true }), true);
  assert.equal(C.shouldMountTray("#/tray/extra", { isTray: true }), true, "a path below the popover's address is still its");
  assert.equal(C.shouldMountTray("#/tray", { isTray: false }), false, "the main window at #/tray is the app");
  assert.equal(C.shouldMountTray("#/tray", { isTray: undefined }), false, "an older shell");
  assert.equal(C.shouldMountTray("#/tray", {}), false);
  assert.equal(C.shouldMountTray("#/tray", null), false, "the web, a PWA, a phone");
  assert.equal(C.shouldMountTray("#/tray/extra", { isTray: false }), false);
  assert.equal(C.shouldMountTray("#/tray/extra", null), false);
  assert.equal(C.shouldMountTray("#/inbox", { isTray: true }), false);
  assert.equal(C.shouldMountTray("#/trays", { isTray: true }), false);
  assert.equal(C.shouldMountTray("", { isTray: true }), false);
  assert.equal(C.isTrayAddress("#/tray"), true);
  assert.equal(C.isTrayAddress("#/traypop"), false);
});

test("routes: the app's own addresses alone (as tray::valid_route)", () => {
  for (const ok of ["#/inbox", "#/inbox/ask_01M9", "#/p/prj_1/t/thr_2", "#/settings/general"]) assert.ok(C.validRoute(ok), ok);
  for (const bad of ["", "/inbox", "https://x.example/", "#//x.example", "#/x\"y", "#/<s>", "#/a#b", `#/${"a".repeat(300)}`]) assert.equal(C.validRoute(bad), false, bad);
});

test("platformOf: a Mac, Windows, else Linux", () => {
  assert.equal(C.platformOf({ platform: "MacIntel" }), "macos");
  assert.equal(C.platformOf({ platform: "Win32" }), "windows");
  assert.equal(C.platformOf({ platform: "Linux x86_64" }), "linux");
  assert.equal(C.platformOf(null), "linux");
});

test("Settings search finds the companion's rows only where General draws them", async () => {
  const F = await load("settings/findSettings");
  const names = (o) => F.generalFinds([], o).map((f) => f.name);
  assert.equal(names({}).includes("Menu bar"), false, "not on the web, a PWA or a phone");
  for (const n of ["Menu bar", "Close to menu bar", "Global shortcut", "Quick capture"]) assert.ok(names({ companion: true }).includes(n), n);
  const areas = [{ tab: "System", area: "general", entries: F.generalFinds([], { companion: true }) }];
  assert.ok(F.findSettings("system tray", false, [], true, areas).some((f) => f.words === "Menu bar"));
  assert.ok(F.findSettings("hotkey", false, [], true, areas).some((f) => f.words === "Global shortcut"));
});
