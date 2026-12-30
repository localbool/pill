// Dark, Light or the system's: chosen in Settings, kept on this device (Dark until one is chosen, as before). The page's own address can still ask for
// one (`?mode=paper` is Light, `?mode=ink` Dark), as the tests and shared links do; the CSS reads `data-mode`.

import { createSignal } from "solid-js";
import { contrast } from "./appearance/color";
import { wordsBy } from "./kit/wordsBy";
import { getPlatform, isConnectOnly } from "./platform";
import { type Mode, type Theme, resolveMode, shownThemeFor } from "./themeChoice";
import { syncDesktopWindowTheme } from "./shell/popoutDesktop";
import { groundTone } from "./appearance/groundTone";

export type { Mode, Theme };

const KEY = "pill.theme";
const NAMES = wordsBy({ dark: "common.app.theme.dark", light: "common.app.theme.light", system: "common.app.theme.system" });
/** Each choice with its name, read in the language spoken as it is read. */
export const THEMES: ReadonlyArray<readonly [Theme, string]> = (["dark", "light", "system"] as const).map((id) => Object.defineProperty([id, ""] as [Theme, string], 1, { enumerable: true, get: () => NAMES[id] }));

const held = (): Theme => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
};
const asked = (): Mode | null => {
  const m = new URLSearchParams(location.search).get("mode");
  return m === "paper" ? "paper" : m === "ink" ? "ink" : null;
};
const light = window.matchMedia("(prefers-color-scheme: light)");
const deviceMode = (): Mode => (light.matches ? "paper" : "ink");
// What the device asks for, as a signal: a picker's System reads true when the device flips under an address's `?mode=`.
const [systemMode, setSystemMode] = createSignal<Mode>(deviceMode(), { ownedWrite: true });
/** Reads the device's scheme into `systemMode` again, wherever it is read: WebKit may change it with no `change` (below). */
const syncDeviceMode = () => setSystemMode(deviceMode());
const resolve = (t: Theme): Mode => resolveMode(t, deviceMode());

const [theme, setThemeNow] = createSignal<Theme>(held(), { ownedWrite: true });
const [mode, setModeNow] = createSignal<Mode>(asked() ?? resolve(held()), { ownedWrite: true });
export { mode, theme };

/** The choice that names what the page shows, for a Theme picker (Settings' Appearance, onboarding's Theme): see `shownThemeFor`. */
export const shownTheme = (): Theme => shownThemeFor(theme(), mode(), systemMode());

// The theme and mode last set, read back at once: a signal shows a new value only once Solid flushes its writes.
let chosen: Theme = held();
let shown: Mode = mode();

/** Whether the page follows the device's own Light or Dark: System chosen, and no mode asked for in the address. */
const followsSystem = () => chosen === "system" && !asked();

/**
 * The iOS / Android app's own chrome (status bar, window behind the page) follows the page's mode; nothing elsewhere.
 * Following the device, iOS stops pinning its style, so the page reads the device's scheme again: once it has, the
 * mode is resolved again, as WebKit may not say so with a `change`.
 */
function syncNative(m: Mode) {
  if (!isConnectOnly()) return;
  const follows = followsSystem();
  void getPlatform()
    .appearance?.setMode(follows ? m : wordsMode(m), follows, grounds?.[m], grounds ?? undefined)
    .then(() => {
      // iOS unpinning its style may change the device's scheme with no `change`: a picker's System reads it either way.
      syncDeviceMode();
      if (!follows || !followsSystem()) return;
      const next = resolve("system");
      if (next !== shown) apply(next);
    });
}

/** The browser's chrome over the page (a PWA's title bar, a phone browser's address bar): the page's own ground. */
export const THEME_COLOR: Readonly<Record<Mode, string>> = { ink: "#121311", paper: "#f4f4f1" };

/**
 * The grounds the page was last drawn on, from the snapshot `public/boot-guard.js` paints by (`appearance/apply.ts`), or
 * null for Pill Default's. This module runs before the choices are read (`startAppearance`): without them the app's own
 * chrome would be told Pill Default's ground first at every start, and flash it.
 */
function keptGrounds(): Readonly<Record<Mode, string>> | null {
  try {
    const text = localStorage.getItem("pill.appearance.off") === null ? localStorage.getItem("pill.appearance.boot") : null;
    const boot = text ? JSON.parse(text) : null;
    if (boot?.v !== 1) return null;
    const [ink, paper] = [boot.look?.dark?.["--u-ground"], boot.look?.light?.["--u-ground"]];
    return isGround(ink) && isGround(paper) ? { ink, paper } : null;
  } catch {
    return null;
  }
}
const isGround = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/** A palette's grounds where one is chosen over Pill Default (`appearance/store.ts`); null, the two above. */
let grounds: Readonly<Record<Mode, string>> | null = keptGrounds();
/** The page's ground in `m`: what the chrome around it is drawn in. */
export const groundOf = (m: Mode): string => (grounds ?? THEME_COLOR)[m];

/**
 * The mode the system's own words over the page's ground are drawn for (a phone's clock and battery, a window's title):
 * the page's, but where a theme of the member's own has a ground they would not read on (a dark page for its Light), the
 * other. The page moves its own text there by the same measure (`appearance/palettes.ts` `wholeCustom`).
 */
const wordsMode = (m: Mode): Mode => (contrast(m === "paper" ? "#000000" : "#FFFFFF", groundOf(m)) >= 3 ? m : m === "paper" ? "ink" : "paper");

/** Takes a palette's grounds, or null for Pill Default's: the title bar and the native window follow at once. */
export function setGrounds(next: Readonly<Record<Mode, string>> | null): void {
  if (next?.ink === grounds?.ink && next?.paper === grounds?.paper) return;
  grounds = next;
  syncThemeColor(shown);
  syncNative(shown);
  syncDesktop();
}

/** The desktop app's windows (the main one and every pop-out): their title bars on the page's ground, their words as they read on it. */
const syncDesktop = (): void => syncDesktopWindowTheme(followsSystem() ? "system" : wordsMode(shown) === "paper" ? "light" : "dark", groundOf(shown));

/** Called before the page takes on another mode: `main.tsx` has every transition held for that frame. */
let beforeMode: () => void = () => {};
export const onBeforeMode = (f: () => void): void => void (beforeMode = f);

/**
 * Sets the page's `theme-color` to the mode's ground (index.html ships Dark's, the mode until one is chosen), and paints
 * the root and the body in it. Chrome and an earlier Safari draw their bar from the first, a new element each time the
 * ground changes. Safari 26 and later reads the page's own background instead, a home-screen app's status bar too, and
 * follows it live only while nothing fixed stands at the window's top: the body is not (`design/app.css`).
 */
export function syncThemeColor(m: Mode, doc: Document = document): void {
  // The ground's own tone, for what is drawn in one of two inks: the wordmark (design/sidebar-ux.css).
  doc.documentElement.dataset.ground = groundTone(m, groundOf(m));
  if (typeof doc.querySelectorAll !== "function") return;
  const ground = groundOf(m);
  const metas = [...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  if (metas.length !== 1 || metas[0]!.content !== ground) {
    // A page that takes no element out (a unit test's stand-in) has each one's words changed instead.
    const removable = metas.every((meta) => typeof meta.remove === "function");
    if (doc.head && removable) {
      const meta = doc.createElement("meta");
      meta.name = "theme-color";
      meta.content = ground;
      for (const old of metas) old.remove();
      doc.head.append(meta);
    } else for (const meta of metas) meta.content = ground;
  }
  for (const el of [doc.documentElement, doc.body]) if (el?.style) el.style.backgroundColor = ground;
}

function apply(m: Mode) {
  syncDeviceMode();
  if (m !== shown) beforeMode();
  shown = m;
  setModeNow(m);
  document.documentElement.dataset.mode = m;
  syncThemeColor(m);
  syncNative(m);
  syncDesktop();
}

/** The theme taken on in this page: from a choice made here, or in another window of the app (`storage`). */
function take(t: Theme): void {
  chosen = t;
  setThemeNow(t);
  apply(resolve(t));
}

/** Sets the theme on this device, at once (over what the address asked for). */
export function setTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    // Private mode: it holds for this page only.
  }
  take(t);
}

// Another window of the app (a pop-out, another tab) chose a theme: this one follows at once. `storage` is told only to
// the other windows of the origin, never to the one that wrote it. (A page with no window events, a unit test's
// stand-in, has no other window to follow.)
if (typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY || e.storageArea !== localStorage) return;
    const v = e.newValue;
    take(v === "light" || v === "system" || v === "dark" ? v : "dark");
  });
}

light.addEventListener("change", () => {
  syncDeviceMode();
  if (followsSystem()) apply(resolve("system"));
});
document.documentElement.dataset.mode = shown;
syncThemeColor(shown);
syncNative(shown);
syncDesktop();
