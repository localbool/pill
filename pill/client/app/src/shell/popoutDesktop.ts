// The desktop shell's window methods (`pill/desktop/src/script.rs`, Wave N3), with no import of its own: `theme.ts`
// reads it as the page starts, before the router, the sync or a toast are there. `shell/popout.ts` is the rest.

export type PopoutKind = "deliverable" | "ask" | "thread";

/** The desktop shell's window methods; each optional, so an older shell (or none) offers none. */
export interface DesktopWindows {
  openWindow?(req: { kind: PopoutKind; targetKey: string; hash: string; title?: string; width?: number; height?: number; theme?: string | null; ground?: string | null }): Promise<unknown>;
  focusMainWindow?(hash?: string | null): Promise<unknown>;
  closeWindow?(): Promise<unknown>;
  setWindowTheme?(theme: string | null, ground?: string | null): Promise<unknown>;
  listWindows?(): Promise<unknown>;
  onWindowNavigate?(cb: (hash: string) => void): () => unknown;
}

/** The shell's methods from the page's globals, or null where there is no shell. */
export const desktopOf = (g: unknown): DesktopWindows | null => {
  const d = (g as { __PILL_DESKTOP__?: DesktopWindows } | undefined)?.__PILL_DESKTOP__;
  return d && typeof d === "object" ? d : null;
};

/** The theme a window's own title bar takes: Dark, Light, or the system's (null). */
export const shellTheme = (t: string): "dark" | "light" | null => (t === "dark" || t === "light" ? t : null);

/** The page's ground as the shell takes it, for the title bar over it: `#RRGGBB`, or null (the system's own). */
export const shellGround = (g: string | null | undefined): string | null => (typeof g === "string" && /^#[0-9a-f]{6}$/i.test(g) ? g : null);

let onShow: { theme: "dark" | "light" | null; ground: string | null } = { theme: "dark", ground: null };
/**
 * The title bar as `theme.ts` last gave it, for a window opened now (this module and `popout.ts` reach no theme): the
 * tone its words read in on the page's ground, not the theme chosen, which on a theme of the member's own can be the other.
 */
export const chromeOnShow = (): Readonly<typeof onShow> => onShow;

/**
 * The shell's windows follow the theme chosen here (`theme.ts`): their title bars, in every window at once, on the
 * page's `ground`. A shell from before the ground takes the theme alone.
 */
export function syncDesktopWindowTheme(theme: string, ground: string | null = null, d: DesktopWindows | null = desktopOf(globalThis)): void {
  onShow = { theme: shellTheme(theme), ground: shellGround(ground) };
  if (!d?.setWindowTheme) return;
  try {
    void Promise.resolve(d.setWindowTheme(onShow.theme, onShow.ground)).catch(() => undefined);
  } catch {
    // An older shell, or one with no windows of its own: its title bars follow the system.
  }
}

/**
 * "Open in new window" as a surface that must not reach the router (the Deliverable Surface, also drawn on a server for
 * its tests) offers it: `shell/popout.ts` puts its own in as the app starts; until then, and anywhere it never loads,
 * nothing is offered.
 */
export interface PopoutMenu {
  offers(key: string): boolean;
  openDeliverable(id: string, project: string | null, title: string): void;
  shortcut(): string;
}
let menu: PopoutMenu | null = null;
export function setPopoutMenu(m: PopoutMenu): void {
  menu = m;
}
export const popoutMenu: PopoutMenu = {
  offers: (key) => menu?.offers(key) ?? false,
  openDeliverable: (id, project, title) => menu?.openDeliverable(id, project, title),
  shortcut: () => menu?.shortcut() ?? "",
};

/** Whether this page is a pop-out (`?popout=1`). Read once: a page never becomes one or stops being one. */
export function isPopoutSearch(search: string): boolean {
  return new URLSearchParams(search).get("popout") === "1";
}
let popoutHere: boolean | null = null;
export function isPopoutWindow(): boolean {
  return (popoutHere ??= isPopoutSearch(typeof location === "undefined" ? "" : location.search));
}
