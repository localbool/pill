// Pop-out windows (Wave N3): a Deliverable, an Inbox Ask or a Thread opened in a window of its own, to keep beside
// another across monitors. ⌘⇧Click (Ctrl+Shift+Click off Apple devices) on its row, card or link, or "Open in new
// window" in its menu.
//
// The desktop app opens a native window of its own (`window.__PILL_DESKTOP__.openWindow`, `pill/desktop/src/windows.rs`),
// one per target: asked again, the one open comes forward. A browser or an installed PWA opens the same page at
// `/?popout=1#<route>` with `window.open`. A phone and the iOS / Android app offer none of it.
//
// A pop-out is the app again on the same origin, so it shares the hub, the sign-in and the theme; `?popout=1` draws it
// as one focused surface (`App.tsx`, `PopoutBar.tsx`, `design/popout.css`): no sidebar, rail, dock or onboarding.

import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { getPlatform, isConnectOnly } from "../platform";
import { phone } from "../route";
import { toast } from "../kit/Toast";
import { isApplePlatform } from "./newShortcut";
import { desktopOf, groundOnShow, isPopoutSearch, isPopoutWindow, setPopoutMenu, shellTheme, type DesktopWindows, type PopoutKind } from "./popoutDesktop";

export { syncDesktopWindowTheme } from "./popoutDesktop";
export type { DesktopWindows, PopoutKind };

/** What a pop-out shows: its kind and id, the key one pop-out is kept per, its route, and what its window is called. */
export interface PopoutTarget {
  kind: PopoutKind;
  id: string;
  /** `deliverable:<id>`, `ask:<id>`, `thread:<id>`: one pop-out per key. */
  key: string;
  /** The app's own route: `#/deliverable/<id>`, `#/p/<project>/inbox/<id>`, `#/p/<project>/t/<id>`. */
  hash: string;
  title: string;
  project: string | null;
}

/** What deciding reads, so the tests can say it: the page's address and globals, the device's kind and frame. */
export interface PopoutEnv {
  search: string;
  kind: string;
  phone: boolean;
  desktop: DesktopWindows | null;
  canWindowOpen: boolean;
}

/** The page as it is now. */
export function popoutEnv(): PopoutEnv {
  let kind = "web";
  try {
    kind = getPlatform().kind;
  } catch {
    // No platform yet: a browser.
  }
  return {
    search: typeof location === "undefined" ? "" : location.search,
    kind,
    phone: phone(),
    desktop: desktopOf(globalThis),
    canWindowOpen: typeof window !== "undefined" && typeof window.open === "function",
  };
}

/** Whether this page is a pop-out (`?popout=1`): kept import-free in `popoutDesktop` for the split pane's own check. */
export { isPopoutSearch, isPopoutWindow };

/**
 * Whether this device offers "Open in new window": never on a phone's frame nor in the iOS / Android app; the desktop app
 * when its shell has windows of its own (an older one has none); a browser or a PWA when it can open a window.
 */
export function canOpenNewWindowIn(env: PopoutEnv): boolean {
  if (env.phone || isConnectOnly(env.kind as Parameters<typeof isConnectOnly>[0])) return false;
  if (env.kind === "desktop") return typeof env.desktop?.openWindow === "function";
  return env.canWindowOpen;
}
export function canOpenNewWindow(): boolean {
  return canOpenNewWindowIn(popoutEnv());
}

/** ⌘⇧Click on an Apple device, Ctrl+Shift+Click elsewhere: a main-button click with exactly those two held. */
export function isPopoutClick(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, apple: boolean = isApplePlatform()): boolean {
  if (e.button !== 0 || !e.shiftKey || e.altKey) return false;
  return apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** The shortcut as a menu says it beside "Open in new window". */
export function popoutShortcutLabel(apple: boolean = isApplePlatform()): string {
  return t(apple ? "shell.popout.shortcutApple" : "shell.popout.shortcut");
}

const enc = encodeURIComponent;
const within = (project: string | null | undefined) => (project ? `p/${enc(project)}/` : "");
const named = (title: string | null | undefined, fallback: string) => (title ?? "").trim() || fallback;

export function deliverablePopoutTarget(id: string, project?: string | null, title?: string | null): PopoutTarget {
  return { kind: "deliverable", id, key: `deliverable:${id}`, hash: `#/${within(project)}deliverable/${enc(id)}`, title: named(title, t("common.deliverable")), project: project ?? null };
}
export function askPopoutTarget(id: string, project?: string | null, title?: string | null): PopoutTarget {
  return { kind: "ask", id, key: `ask:${id}`, hash: `#/${within(project)}inbox/${enc(id)}`, title: named(title, t("shell.popout.inboxAsk")), project: project ?? null };
}
export function threadPopoutTarget(id: string, project?: string | null, title?: string | null): PopoutTarget {
  return { kind: "thread", id, key: `thread:${id}`, hash: `#/${within(project)}t/${enc(id)}`, title: named(title, t("common.thread")), project: project ?? null };
}

/** What a route shows as a pop-out would key it (`thread:<id>`), or null: the route a pop-out is on now. */
export function popoutKeyOf(hash: string): string | null {
  const path = hash.replace(/^#\/?/, "").split("?")[0]!.split("/").filter(Boolean);
  const inProject = path[0] === "p";
  const parts = inProject ? path.slice(2) : path;
  // Home's own Inbox (`#/inbox/home/<ask>`): what follows reads as in any other.
  if (!inProject && parts[0] === "inbox" && parts[1] === "home") parts.splice(1, 1);
  const id = (at: number) => {
    try {
      return decodeURIComponent(parts[at] ?? "");
    } catch {
      return parts[at] ?? "";
    }
  };
  if ((parts[0] === "deliverable" || parts[0] === "page") && parts[1]) return `deliverable:${id(1)}`;
  if (parts[0] === "inbox" && parts[1] && parts[1] !== "notice" && parts[1] !== "history") return `ask:${id(1)}`;
  if (parts[0] === "t" && parts[1]) return `thread:${id(1)}`;
  return null;
}

/** Whether this is a pop-out already showing `key`: its own "Open in new window" would open itself again. */
export function isPoppedOutOn(key: string): boolean {
  return isPopoutWindow() && typeof location !== "undefined" && popoutKeyOf(location.hash) === key;
}

/** "Open in new window" for this target: offered here, and not in its own pop-out. */
export function offersPopout(key: string): boolean {
  return canOpenNewWindow() && !isPoppedOutOn(key);
}

/** The sizes a browser's pop-out opens at (the desktop shell keeps its own, `windows.rs`). */
const SIZE: Readonly<Record<PopoutKind, readonly [number, number]>> = { deliverable: [1040, 780], ask: [760, 820], thread: [880, 800] };

/** A pop-out's address on this origin: the app's own page, `?popout=1`, the target's route. */
export function popoutUrl(target: Pick<PopoutTarget, "hash">, origin: string, pathname = "/"): string {
  return `${origin}${pathname || "/"}?popout=1${target.hash}`;
}

/** The theme the shell's windows take: the member's choice, or the system's. */
const storedTheme = (): "dark" | "light" | "system" => {
  try {
    const v = localStorage.getItem("pill.theme");
    return v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
};

/** What a refusal from the shell says: the cap in its own words, anything else as one line. */
export function popoutRefusal(err: unknown): string {
  const said = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /at most \d+ windows/i.test(said) ? t("shell.popout.tooMany") : t("shell.popout.failed");
}

/**
 * Opens the target in a window of its own: the desktop shell's (one per target, brought forward when open), else the
 * browser's. False when this device offers none, or the shell refused (said in a toast).
 */
export async function openInNewWindow(target: PopoutTarget, env: PopoutEnv = popoutEnv()): Promise<boolean> {
  if (!canOpenNewWindowIn(env)) return false;
  const d = env.desktop;
  if (env.kind === "desktop" && d?.openWindow) {
    try {
      await d.openWindow({ kind: target.kind, targetKey: target.key, hash: target.hash, title: target.title, theme: shellTheme(storedTheme()), ground: groundOnShow() });
      return true;
    } catch (e) {
      toast(popoutRefusal(e));
      return false;
    }
  }
  const [w, h] = SIZE[target.kind];
  // `noopener`: the pop-out holds no handle on this page; a window of its size, not a tab, where the browser allows it.
  window.open(popoutUrl(target, location.origin, location.pathname), "_blank", `noopener,popup,width=${w},height=${h}`);
  return true;
}

/**
 * Handles a click that asks for a pop-out (⌘⇧Click where this device offers one): opened, and the click taken so it
 * neither opens the target here nor picks it. False for any other click, left to its own handler.
 */
export function takePopoutClick(e: MouseEvent, target: () => PopoutTarget): boolean {
  if (!isPopoutClick(e) || !canOpenNewWindow()) return false;
  e.preventDefault();
  e.stopPropagation();
  void openInNewWindow(target());
  return true;
}

/**
 * ⌘⇧Click anywhere in `el` asks for a pop-out, taken in the capture phase: before the click reaches the control inside
 * that would open the target here (its own handler then never runs). Every other click passes as it was.
 */
export function capturePopoutClicks(el: HTMLElement, target: () => PopoutTarget): void {
  el.addEventListener("click", (e) => void takePopoutClick(e, target), true);
}

/**
 * "Open in main": the main window brought forward on this route (the desktop shell opens it again if it was closed). A
 * browser's pop-out has no handle on the page that opened it, so it becomes the full app itself, on the same route.
 */
export async function openInMainWindow(hash: string = typeof location === "undefined" ? "" : location.hash, env: PopoutEnv = popoutEnv()): Promise<void> {
  const route = hash.startsWith("#/") ? hash : null;
  if (env.kind === "desktop" && env.desktop?.focusMainWindow) {
    try {
      await env.desktop.focusMainWindow(route);
    } catch {
      toast(t("shell.popout.mainFailed"));
    }
    return;
  }
  location.assign(`${location.pathname || "/"}${route ?? ""}`);
}

/**
 * Where the shell tells this window to go (a pop-out asked again for another revision, "Open in main"): `go` takes the
 * route as a press would. The returned function stops listening.
 */
export function usePopoutNavigation(go: (hash: string) => void, d: DesktopWindows | null = desktopOf(globalThis)): () => void {
  if (!d?.onWindowNavigate) return () => {};
  try {
    const off = d.onWindowNavigate((hash) => {
      if (typeof hash === "string" && hash.startsWith("#/")) go(hash);
    });
    return () => void Promise.resolve(off?.()).catch(() => undefined);
  } catch {
    return () => {};
  }
}

/** The structured words the pop-out's bar shows for its target's kind. */
export const POPOUT_KIND_WORD: Readonly<Record<PopoutKind, string>> = {
  get deliverable() {
    return t("common.deliverable");
  },
  get ask() {
    return t("shell.popout.inboxAsk");
  },
  get thread() {
    return t("common.thread");
  },
};

/** The kind a pop-out's route shows, for its bar; null for a route that is none of them (a pop-out moved elsewhere). */
export function popoutKindOf(hash: string): PopoutKind | null {
  const key = popoutKeyOf(hash);
  return key ? (key.slice(0, key.indexOf(":")) as PopoutKind) : null;
}

// The Deliverable Surface's "Open in new window" (`popoutMenu`), from now on.
setPopoutMenu({
  offers: offersPopout,
  openDeliverable: (id, project, title) => void openInNewWindow(deliverablePopoutTarget(id, project, title)),
  shortcut: () => popoutShortcutLabel(),
});
