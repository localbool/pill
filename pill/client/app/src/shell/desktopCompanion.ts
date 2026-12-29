// The desktop app's Menu Bar companion and global quick-capture shortcut, as the page sees them
// (`pill/desktop/src/tray.rs`, `hotkey.rs`): a typed bridge over `window.__PILL_DESKTOP__.companion`, unavailable on
// the web, a PWA, the phones and an older desktop shell; and the pure half of the shortcut recorder: a key press read
// as an accelerator in the shell's one canonical form (`CommandOrControl+Shift+P`, `Alt+Space`), checked as the shell
// checks it (a key and Command, Control, Alt or Super, or a bare F1–F12; nothing the system keeps), and drawn as keycaps
// (`⌥ Space` on a Mac, `Ctrl Alt K` elsewhere). Both off by default: nothing here turns either on.
//
// Of the app it imports its words alone: the unit tests (`desktopCompanion.test.mjs`) read it with no page.

import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import type { Key } from "../i18n/types";

export type CompanionPlatform = "macos" | "linux" | "windows";
export type HotkeyAction = "quick_capture" | "summon";

/** Why keys are no shortcut, as the shell says it (`hotkey::Problem`). */
export type Problem = { code: "empty" } | { code: "invalid"; part: string } | { code: "no_key" } | { code: "needs_modifier" } | { code: "reserved"; owner: string };

/** Where the global shortcut stands (`tray::HotkeyStatus`). */
export type HotkeyStatus =
  | { state: "off" }
  | { state: "active" }
  | { state: "paused" }
  | { state: "invalid"; problem: Problem }
  | { state: "conflict"; owner: string | null }
  | { state: "unsupported"; reason: string }
  | { state: "error"; reason: string };

/** What the shell says (`tray::State`). */
export interface CompanionState {
  platform: CompanionPlatform;
  hotkey_supported: boolean;
  tray_enabled: boolean;
  close_to_tray: boolean;
  hotkey_enabled: boolean;
  hotkey_accelerator: string | null;
  hotkey_action: HotkeyAction;
  tray_active: boolean;
  /** Why the Menu Bar is on but not shown: `no_tray_host` (Linux), `failed`. */
  tray_reason?: string | null;
  hotkey: HotkeyStatus;
  recording: boolean;
}

/** The shell's companion methods (`script.rs`, `companion`). */
export interface CompanionApi {
  version: number;
  /** True in the Menu Bar popover's own window alone (`script.rs`): the app draws the popover there and nowhere else. */
  isTray?: boolean;
  getState(): Promise<CompanionState>;
  setTray(on: boolean): Promise<CompanionState>;
  setCloseToTray(on: boolean): Promise<CompanionState>;
  setHotkey(req: { enabled: boolean; accelerator?: string | null; action?: HotkeyAction }): Promise<CompanionState>;
  setRecording(on: boolean): Promise<CompanionState>;
  openSystemSettings(pane: "keyboard" | "accessibility"): Promise<boolean>;
  setStatus(s: { running: number; waiting: number }): Promise<void>;
  openMain(route?: string | null): Promise<void>;
  hide(): Promise<void>;
  quit(): Promise<void>;
  onState(cb: (s: CompanionState) => void): () => void;
  onFocusComposer(cb: () => void): () => void;
  onNavigate(cb: (route: string) => void): () => void;
}

const METHODS = ["getState", "setTray", "setCloseToTray", "setHotkey", "setRecording", "openSystemSettings", "setStatus", "openMain", "hide", "quit", "onState", "onFocusComposer", "onNavigate"] as const;

/**
 * The companion when this page runs in a desktop shell that has one, else null. A test harness (`__PILL_TEST__`) may
 * stand one in as `__PILL_TEST_COMPANION__` for the screenshots; a shipped page never reads it.
 */
export function companionApi(g: unknown = globalThis): CompanionApi | null {
  const w = (g ?? {}) as { __PILL_DESKTOP__?: { companion?: unknown }; __PILL_TEST__?: unknown; __PILL_TEST_COMPANION__?: unknown };
  let c: unknown = null;
  try {
    c = w.__PILL_DESKTOP__?.companion ?? (w.__PILL_TEST__ === true ? w.__PILL_TEST_COMPANION__ : null);
  } catch {
    return null;
  }
  if (!c || typeof c !== "object") return null;
  const api = c as Record<string, unknown>;
  return METHODS.every((m) => typeof api[m] === "function") ? (c as CompanionApi) : null;
}

/** The popover's own address: drawn in place of the app (`main.tsx`), never a screen of the main window's. */
export const TRAY_HASH = "#/tray";
/** Whether an address is the popover's (`#/tray`, with a query or a path below it). */
export const isTrayAddress = (hash: string): boolean => hash === TRAY_HASH || hash.startsWith(`${TRAY_HASH}?`) || hash.startsWith(`${TRAY_HASH}/`);

/**
 * Whether this page draws the Menu Bar popover in place of the app: at its address, and only in the popover's own
 * window (the shell says so, `isTray`). `#/tray` anywhere else is the app.
 */
export function shouldMountTray(hash: string, api: Pick<CompanionApi, "isTray"> | null | undefined): boolean {
  return isTrayAddress(hash) && api?.isTray === true;
}

/** The address the main window opens Settings at for the companion's rows. */
export const SETTINGS_ROUTE = "#/settings/general";

/**
 * The shortcut offered by Reset and set when the shortcut is turned on with none: ⌥Space on a Mac (Spotlight is
 * ⌘Space); Ctrl+Alt+Space elsewhere (Alt+Space is the window menu on GNOME, KDE and Xfce, and Windows).
 */
export function recommendedFor(p: CompanionPlatform): string {
  return p === "macos" ? "Alt+Space" : "Ctrl+Alt+Space";
}

// ------------------------------------------------------------------------------------------------ accelerators

export interface Mods {
  cmdOrCtrl: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  sup: boolean;
}
export interface Accelerator {
  mods: Mods;
  key: string;
}

/** The keys the shell takes beside letters, digits and F1–F12, by their canonical names. */
const NAMED = ["Space", "Tab", "Delete", "Up", "Down", "Left", "Right", "Minus", "Equal", "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight", "Backslash", "Backquote"];
const SYMBOLS: Record<string, string> = { "-": "Minus", "=": "Equal", ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "'": "Quote", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", "`": "Backquote" };
const ALIASES: Record<string, string> = { spacebar: "Space", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", grave: "Backquote" };
/** The most characters an accelerator is read from (`hotkey::MOST`). */
export const MOST = 64;

function readKey(part: string): string | null {
  if (part.length === 1) {
    if (/[a-z]/i.test(part)) return part.toUpperCase();
    if (/[0-9]/.test(part)) return part;
    return SYMBOLS[part] ?? null;
  }
  const f = /^f(\d{1,2})$/i.exec(part);
  if (f) {
    const n = Number(f[1]);
    return n >= 1 && n <= 12 ? `F${n}` : null;
  }
  const lower = part.toLowerCase();
  if (ALIASES[lower]) return ALIASES[lower]!;
  return NAMED.find((n) => n.toLowerCase() === lower) ?? null;
}

/** Reads an accelerator, any modifier names and case. */
export function parseAccelerator(text: string): Accelerator | Problem {
  const t = text.trim();
  if (!t) return { code: "empty" };
  if (t.length > MOST) return { code: "invalid", part: "too long" };
  const mods: Mods = { cmdOrCtrl: false, ctrl: false, alt: false, shift: false, sup: false };
  let key: string | null = null;
  for (const raw of t.split("+")) {
    const part = raw.trim();
    const lower = part.toLowerCase();
    if (!part) return { code: "invalid", part: "+" };
    if (["commandorcontrol", "cmdorctrl", "commandorctrl", "cmdorcontrol", "cmd", "command"].includes(lower)) mods.cmdOrCtrl = true;
    else if (lower === "ctrl" || lower === "control") mods.ctrl = true;
    else if (lower === "alt" || lower === "option" || lower === "opt") mods.alt = true;
    else if (lower === "shift") mods.shift = true;
    else if (["super", "meta", "win", "logo"].includes(lower)) mods.sup = true;
    else {
      const k = readKey(part);
      if (!k || key) return { code: "invalid", part: [...part].slice(0, 16).join("") };
      key = k;
    }
  }
  if (!key) return { code: "no_key" };
  return { mods, key };
}

export const isProblem = (v: Accelerator | Problem): v is Problem => "code" in v;

/** The one way an accelerator is written: the modifiers in a fixed order, then the key. */
export function canonical(a: Accelerator): string {
  const m = a.mods;
  const parts = ([
    [m.cmdOrCtrl, "CommandOrControl"],
    [m.ctrl, "Ctrl"],
    [m.alt, "Alt"],
    [m.shift, "Shift"],
    [m.sup, "Super"],
  ] as const)
    .filter(([on]) => on)
    .map(([, n]) => n as string);
  return [...parts, a.key].join("+");
}

/** The modifiers as the system has them: on a Mac `CommandOrControl` and `Super` are Command; elsewhere Control and the logo key. */
export function effective(a: Accelerator, p: CompanionPlatform): { cmd: boolean; ctrl: boolean; alt: boolean; shift: boolean } {
  const m = a.mods;
  return p === "macos" ? { cmd: m.cmdOrCtrl || m.sup, ctrl: m.ctrl, alt: m.alt, shift: m.shift } : { cmd: m.sup, ctrl: m.cmdOrCtrl || m.ctrl, alt: m.alt, shift: m.shift };
}

type Reserved = [cmd: boolean, ctrl: boolean, alt: boolean, shift: boolean, key: string, owner: string];
const MAC_RESERVED: Reserved[] = [
  [true, false, false, false, "Space", "Spotlight"],
  [false, true, false, false, "Space", "Input Sources"],
  [true, true, false, false, "Space", "Emoji & Symbols"],
  [true, false, false, false, "Tab", "App Switcher"],
  [true, false, false, false, "Q", "Quit"],
  [true, false, false, false, "H", "Hide"],
  [true, false, false, false, "M", "Minimize"],
  [true, false, false, false, "W", "Close Window"],
  [true, false, false, false, "C", "Copy"],
  [true, false, false, false, "V", "Paste"],
  [true, false, false, false, "X", "Cut"],
  [true, false, false, false, "Z", "Undo"],
  [true, true, false, false, "Q", "Lock Screen"],
  [true, false, false, true, "3", "Screenshot"],
  [true, false, false, true, "4", "Screenshot"],
  [true, false, false, true, "5", "Screenshot"],
];
const OTHER_RESERVED: Reserved[] = [
  [false, false, true, false, "Tab", "Window Switcher"],
  [false, false, true, false, "F4", "Close Window"],
  [false, true, true, false, "Delete", "System"],
  [false, true, false, false, "C", "Copy"],
  [false, true, false, false, "V", "Paste"],
  [false, true, false, false, "X", "Cut"],
  [false, true, false, false, "Z", "Undo"],
];

/** Who has the shortcut on this system, when the system keeps it (the same lists as `hotkey::check_os_reserved`). */
export function reservedBy(a: Accelerator, p: CompanionPlatform): string | null {
  const e = effective(a, p);
  const hit = (p === "macos" ? MAC_RESERVED : OTHER_RESERVED).find(([cmd, ctrl, alt, shift, key]) => e.cmd === cmd && e.ctrl === ctrl && e.alt === alt && e.shift === shift && a.key === key);
  return hit ? hit[5] : null;
}

/** Reads and checks an accelerator for this system, as the shell does before it asks the system for it. */
export function validateAccelerator(text: string, p: CompanionPlatform): Accelerator | Problem {
  const a = parseAccelerator(text);
  if (isProblem(a)) return a;
  const e = effective(a, p);
  if (!(e.cmd || e.ctrl || e.alt) && !/^F\d+$/.test(a.key)) return { code: "needs_modifier" };
  const owner = reservedBy(a, p);
  return owner ? { code: "reserved", owner } : a;
}

// ------------------------------------------------------------------------------------------------ the recorder

/** A key press as the recorder reads it (a `KeyboardEvent`'s fields). */
export interface Press {
  code: string;
  key?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const CODES: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Minus: "Minus",
  Equal: "Equal",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Backquote: "Backquote",
};
const MODIFIER_CODES = /^(Shift|Control|Alt|Meta|OS|Super|Hyper|Fn|CapsLock)(Left|Right)?$/;

/** The key a press names by where it is on the keyboard (`KeyK`, `Digit5`, `F5`), whatever layout types there. */
export function keyOfCode(code: string): string | null {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1]!;
  m = /^Digit([0-9])$/.exec(code);
  if (m) return m[1]!;
  m = /^F([1-9]|1[0-2])$/.exec(code);
  if (m) return `F${m[1]}`;
  return CODES[code] ?? null;
}

/** The modifiers a press holds, written as the shell reads them on this system. */
export function modsOf(e: Press, p: CompanionPlatform): Mods {
  return p === "macos" ? { cmdOrCtrl: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, sup: false } : { cmdOrCtrl: false, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, sup: e.metaKey };
}

/**
 * What a press does to the recorder: `cancel` (Escape alone), `held` (modifiers alone: shown live, still recording),
 * `done` with the keys (checked: `problem` when they are no shortcut or the system keeps them) or `ignored` (a key the
 * shell cannot take).
 */
export type Recorded = { kind: "cancel" } | { kind: "held"; mods: Mods } | { kind: "ignored" } | { kind: "done"; accelerator: string; problem: Problem | null };

export function recordPress(e: Press, p: CompanionPlatform): Recorded {
  const mods = modsOf(e, p);
  const any = mods.cmdOrCtrl || mods.ctrl || mods.alt || mods.shift || mods.sup;
  if (e.code === "Escape" && !any) return { kind: "cancel" };
  if (MODIFIER_CODES.test(e.code) || (e.key && /^(Shift|Control|Alt|Meta|OS|AltGraph)$/.test(e.key))) return { kind: "held", mods };
  const key = keyOfCode(e.code);
  if (!key) return { kind: "ignored" };
  const accelerator = canonical({ mods, key });
  const checked = validateAccelerator(accelerator, p);
  return { kind: "done", accelerator, problem: isProblem(checked) ? checked : null };
}

// ------------------------------------------------------------------------------------------------ keycaps

const MAC_KEYS: Record<string, string> = { Up: "↑", Down: "↓", Left: "←", Right: "→", Delete: "⌦", Tab: "⇥", Space: "Space", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Backquote: "`" };
const OTHER_KEYS: Record<string, string> = { ...MAC_KEYS, Delete: "Del", Tab: "Tab" };

/** The keycaps a shortcut is drawn as, in the order the system writes them: `⌃ ⌥ ⇧ ⌘ K` on a Mac, `Ctrl Alt Shift Super K` elsewhere. */
export function keycaps(mods: Mods, key: string | null, p: CompanionPlatform): string[] {
  const out: string[] = [];
  if (p === "macos") {
    if (mods.ctrl) out.push("⌃");
    if (mods.alt) out.push("⌥");
    if (mods.shift) out.push("⇧");
    if (mods.cmdOrCtrl || mods.sup) out.push("⌘");
  } else {
    if (mods.cmdOrCtrl || mods.ctrl) out.push("Ctrl");
    if (mods.alt) out.push("Alt");
    if (mods.shift) out.push("Shift");
    if (mods.sup) out.push("Super");
  }
  if (key) out.push((p === "macos" ? MAC_KEYS : OTHER_KEYS)[key] ?? key);
  return out;
}

/** An accelerator's keycaps, or none when it cannot be read. */
export function acceleratorCaps(text: string | null | undefined, p: CompanionPlatform): string[] {
  if (!text) return [];
  const a = parseAccelerator(text);
  return isProblem(a) ? [] : keycaps(a.mods, a.key, p);
}

// ------------------------------------------------------------------------------------------------ what rows say

/** Why the shortcut cannot work here, in a few words. */
const UNSUPPORTED = { wayland: "shell.companion.unsupportedWayland", windows: "shell.companion.unsupportedWindows", no_display: "shell.companion.unsupportedNoDisplay", no_x11: "shell.companion.unsupportedNoX11" } as const satisfies Record<string, Key>;

/** What the system keeps a shortcut for, by the name the shell and the lists above have for it. A name of its own (Spotlight, an app's) is said as it is. */
const OWNERS = {
  "Input Sources": "shell.companion.owner.inputSources",
  "Emoji & Symbols": "shell.companion.owner.emoji",
  "App Switcher": "shell.companion.owner.appSwitcher",
  Quit: "shell.companion.owner.quit",
  Hide: "common.hide",
  Minimize: "shell.companion.owner.minimize",
  "Close Window": "shell.companion.owner.closeWindow",
  Copy: "common.copy",
  Paste: "shell.companion.owner.paste",
  Cut: "shell.companion.owner.cut",
  Undo: "common.undo",
  "Lock Screen": "shell.companion.owner.lockScreen",
  Screenshot: "shell.companion.owner.screenshot",
  "Window Switcher": "shell.companion.owner.windowSwitcher",
  System: "shell.companion.owner.system",
} as const satisfies Record<string, Key>;
const ownerSaid = (owner: string): string => (Object.hasOwn(OWNERS, owner) ? t(OWNERS[owner as keyof typeof OWNERS]) : owner);

/** A problem as a token: `Conflict: Spotlight`, `Needs a modifier`, `Not set`. */
export function problemWords(problem: Problem): string {
  switch (problem.code) {
    case "empty":
      return t("shell.companion.notSet");
    case "no_key":
      return t("shell.companion.needsKey");
    case "needs_modifier":
      return t("shell.companion.needsModifier");
    case "reserved":
      return t("shell.companion.conflict", { owner: ownerSaid(problem.owner) });
    case "invalid":
      return t("shell.companion.notShortcut");
  }
}

/** Whether the row's feedback is a fault (drawn in the fault colour). */
export function statusIsFault(s: HotkeyStatus): boolean {
  return s.state === "conflict" || s.state === "error" || (s.state === "invalid" && s.problem.code !== "empty");
}

/** The shortcut's state as a token: `Active`, `Paused`, `Conflict: Spotlight`, `Unsupported: Wayland`. */
export function statusWords(st: CompanionState): string {
  const s = st.hotkey;
  switch (s.state) {
    case "off":
      return t("shell.companion.off");
    case "active":
      return t("shell.companion.active");
    case "paused":
      return t("common.paused");
    case "invalid":
      return problemWords(s.problem);
    case "conflict":
      return t("shell.companion.conflict", { owner: s.owner ? ownerSaid(s.owner) : t("shell.companion.anotherApp") });
    case "unsupported":
      return t(Object.hasOwn(UNSUPPORTED, s.reason) ? UNSUPPORTED[s.reason as keyof typeof UNSUPPORTED] : "shell.companion.unsupported");
    case "error":
      // macOS 15.0–15.1 refuses a shortcut with neither Command nor Control (`hotkey::classify_macos_register_status`).
      return t(s.reason === MACOS_MODIFIER_REQUIRED ? "shell.companion.requiresMod" : "shell.companion.notRegistered");
  }
}

/** The shell's reason when macOS 15.0–15.1 refuses a shortcut with neither Command nor Control. */
export const MACOS_MODIFIER_REQUIRED = "macos_modifier_required";

/** Whether the shortcut was refused for want of ⌘ or ⌃ (said on the Shortcut key row, in the fault colour). */
export function needsMacModifier(s: HotkeyStatus): boolean {
  return s.state === "error" && s.reason === MACOS_MODIFIER_REQUIRED;
}

/** The Global shortcut row's line: said only when the shortcut cannot work (the keys' own row says a conflict). */
export function shortcutLine(st: CompanionState): string {
  if (st.hotkey.state === "unsupported") return statusWords(st);
  if (!st.hotkey_supported) return t("shell.companion.unsupported");
  // Refused for want of ⌘ or ⌃: the Shortcut key row says it. Nothing twice.
  if (st.hotkey_enabled && st.hotkey.state === "error" && !needsMacModifier(st.hotkey)) return t("shell.companion.notRegistered");
  return "";
}

/**
 * The Menu Bar row's line: said when the menu bar is on and not shown, or when it was turned off because its icon
 * could not be made (`tray_reason: "failed"`, at launch or as it was turned on).
 */
export function trayWords(st: CompanionState): string {
  if (!st.tray_enabled && st.tray_reason === "failed") return t("shell.companion.trayUnavailable");
  if (!st.tray_enabled || st.tray_active) return "";
  return t(st.tray_reason === "no_tray_host" ? "shell.companion.noTrayHost" : "shell.companion.trayUnavailable");
}

/** An address the shell takes to open the main window at (`tray::valid_route`). */
export function validRoute(route: string): boolean {
  return route.length <= 256 && route.startsWith("#/") && !route.includes("//") && /^[A-Za-z0-9\-_/.:%?=&#]+$/.test(route) && route.indexOf("#", 1) < 0;
}

/** The platform the page runs on, as the companion names it, when the shell has not said. */
export function platformOf(nav: { platform?: string; userAgent?: string } | null | undefined = globalThis.navigator): CompanionPlatform {
  const s = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  if (/Mac/i.test(s)) return "macos";
  if (/Win/i.test(s)) return "windows";
  return "linux";
}
