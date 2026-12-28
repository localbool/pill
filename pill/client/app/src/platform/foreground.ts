// Whether the app is in front, said once for every screen: what the page says (`visibilitychange`, `pagehide`,
// `pageshow`, `focus`) and what the iOS and Android apps say (`platform.onResume`, `platform.onBackground`), as one state.
// A phone's web view may say it is shown late, or not at all: once the app says it is back, it is believed over a page
// that still says hidden, until the page next says anything or the app is put away. Started with the app
// (`startForeground`, main.tsx), so a screen opened long after such a return reads the state as it is.
//
// The sync client is woken here, before any listener hears of a return: a screen's read sent first would sit in a line
// a sleep left half-open, and its bytes read as the line being alive (`Line.check`), so it is redialled seconds late.
// By this order alone, never by who listened first: a browser runs microtasks between two listeners of one event, and
// the apps may hand `resume` to each listener on its own.
//
// Apps before 1.0.4 have no word for being put away: on iOS the end of the grace in the back stands in for it
// (`native.ts`), and on Android the page's own word alone.

// By the folder's name, as every screen takes it (and as the unit tests stand in for it).
import { getPlatform } from "../platform";
import type { ResumeInfo, Unlisten } from "./types";

/**
 * What happened. `return`: in front again, and who said so: the page (`shown`; `focus`, said alone; `restored` from the
 * back-forward cache) or the app (`resumed`). One return may be said more than once, by the page and by the app.
 * `glance`: back from under something that lay over the app, never put away. `background`: put away, said once.
 */
export type ForegroundEvent = { kind: "return"; by: "shown" | "focus" | "restored" | "resumed" } | { kind: "glance" } | { kind: "background" };

interface Listens {
  addEventListener(type: string, fn: (event?: { persisted?: boolean }) => void): void;
  removeEventListener(type: string, fn: (event?: { persisted?: boolean }) => void): void;
}

/** What the signal hears; `globalThis`'s page and this device's bridge in the app. */
export interface ForegroundEnv {
  document?: Listens & { readonly visibilityState: string };
  window?: Listens;
  /** The app's own word, on iOS and Android alone: a browser's and the desktop app's is the page's, heard already. */
  platform?: { onResume(fn: (info?: ResumeInfo) => void): Unlisten; onBackground(fn: () => void): Unlisten } | null;
}

export interface Foreground {
  /** Whether the app is in front now. With nobody listening, what the page says. */
  isForeground(): boolean;
  /** Hears each `ForegroundEvent`, the state already as it says. The page and the app are listened to while anyone is. */
  onEvent(fn: (event: ForegroundEvent) => void): Unlisten;
}

/** The sync client, as far as a return wakes it (`Pill`). */
export interface Wakes {
  /** The page says it is shown again. */
  shown(): void;
  /** The app says it is back, whatever its page says. */
  resumed(): void;
}

/**
 * A signal over the environment `env` gives, read as the first listener comes. `client`: the sync client now, if one is
 * started, woken on each return before any listener hears of it.
 */
export function createForeground(env: () => ForegroundEnv, client: () => Wakes | null = () => null): Foreground {
  const listeners = new Set<{ fn: (event: ForegroundEvent) => void }>();
  const offs: Unlisten[] = [];
  let foreground = true;
  const pageShown = (doc: ForegroundEnv["document"]) => doc?.visibilityState !== "hidden";
  const tell = (event: ForegroundEvent) => {
    for (const l of [...listeners]) {
      if (!listeners.has(l)) continue;
      try {
        l.fn(event);
      } catch (e) {
        // One listener's fault is its own: said, and the rest still hear.
        console.error(e);
      }
    }
  };
  const back = (by: Extract<ForegroundEvent, { kind: "return" }>["by"]) => {
    foreground = true;
    try {
      const c = client();
      if (by === "resumed") c?.resumed();
      else c?.shown();
    } catch (e) {
      // The screens hear of the return all the same.
      console.error(e);
    }
    tell({ kind: "return", by });
  };
  const away = () => {
    if (!foreground) return;
    foreground = false;
    tell({ kind: "background" });
  };
  const listen = (target: Listens | undefined, type: string, fn: (event?: { persisted?: boolean }) => void) => {
    if (!target) return;
    target.addEventListener(type, fn);
    offs.push(() => target.removeEventListener(type, fn));
  };
  const start = () => {
    const { document: doc, window: win, platform } = env();
    foreground = pageShown(doc);
    listen(doc, "visibilitychange", () => (pageShown(doc) ? back("shown") : away()));
    listen(win, "pagehide", away);
    // iOS Safari and a home-screen app may say a return with one of these alone. Neither counts while the page says it
    // is hidden, nor, but for a page restored, while the app is in front already.
    listen(win, "pageshow", (event) => {
      if (!pageShown(doc)) return;
      if (event?.persisted === true) back("restored");
      else if (!foreground) back("shown");
    });
    listen(win, "focus", () => {
      if (!foreground && pageShown(doc)) back("focus");
    });
    if (!platform) return;
    offs.push(
      platform.onResume((info) => {
        if (info?.fromBackground === false && foreground) tell({ kind: "glance" });
        else back("resumed");
      }),
    );
    // Even while the page says hidden already: it has nothing more to say then, and the app was in front all the same.
    offs.push(platform.onBackground(away));
  };
  const stop = () => {
    for (const off of offs.splice(0)) off();
  };
  return {
    isForeground: () => (listeners.size ? foreground : pageShown(env().document)),
    onEvent(fn) {
      const l = { fn };
      if (!listeners.size) start();
      listeners.add(l);
      return () => {
        if (listeners.delete(l) && !listeners.size) stop();
      };
    },
  };
}

/** The iOS or Android app's bridge; null anywhere else, and where there is none. */
function appBridge(): ForegroundEnv["platform"] {
  try {
    const p = getPlatform();
    return p.kind === "ios" || p.kind === "android" ? p : null;
  } catch {
    return null;
  }
}

/** What a return wakes first (`startForeground`). */
let syncClient: () => Wakes | null = () => null;

const shared = createForeground(
  () => {
    const g = globalThis as unknown as Pick<ForegroundEnv, "document" | "window">;
    return {
      document: g.document,
      window: g.window,
      get platform() {
        return appBridge();
      },
    };
  },
  () => syncClient(),
);

/** Whether the app is in front (`Foreground.isForeground`). */
export const isForeground = (): boolean => shared.isForeground();

/** Hears the app go and come back, until undone (`Foreground.onEvent`). */
export const onForegroundEvent = (fn: (event: ForegroundEvent) => void): Unlisten => shared.onEvent(fn);

/** Keeps the signal for the app's life, from before its first screen, and has it wake `client` first: main.tsx's alone. */
export function startForeground(client: () => Wakes | null): Unlisten {
  syncClient = client;
  return shared.onEvent(() => {});
}
