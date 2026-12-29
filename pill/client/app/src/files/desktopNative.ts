// Finder interop in the desktop app (Wave N4): a local file opened in its default app, shown in Finder / Files /
// Explorer by the shell itself, and any file dragged out of Pill into Finder, Mail, Slack or the desktop as a real file.
//
// The shell offers four frozen methods on `window.__PILL_DESKTOP__` (`pill/desktop/src/script.rs`, `files_native.rs`),
// allowed from the hub's own page in the main window alone: `revealPath`, `openDefault`, `stageDragFile` and
// `startNativeDrag`. A browser, the PWA and the phone and tablet apps have none, so every control built on them is
// drawn only where `desktopFilesAvailable()` says so. A pop-out window (Wave N3, `?popout=1`) has none either: the shell
// grants these to `main` alone, so a popped-out file never offers what the shell would refuse. A test page stands one
// in with `__pillDesktopFiles` (only with `__PILL_TEST__`).
//
// A drag out is the mouse's alone: a press of the main button that moves `DRAG_THRESHOLD_PX` or more hands the file to
// the system's own drag (copy only: the original is never moved or deleted), and the click that would follow is
// swallowed; a press that moves less is a click as before. A finger, a pen and Pill's own drags (the sidebar's rows, a
// reference into the composer) never start one. A file already on this computer is dragged from where it is; any other
// (the hub's copy, a deliverable's revision, a file on another machine) is staged first into the shell's own temporary
// folder once the mouse crosses `DRAG_THRESHOLD_PX`, so a plain click never reads or stages a file.

import { createSignal, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";
import { dropLocalFile, localFileOf } from "../deliverables/localBytes";
import { isPopoutSearch } from "../shell/popoutDesktop";
import "../i18n/catalogs/en/filesScreen";
import { t } from "../i18n/t";

/** What `stageDragFile` takes: the file's name, and its bytes as the hub's stream address or (small files) base64. */
export interface StageRequest {
  filename: string;
  stream_url?: string;
  bytes_b64?: string;
}

/** Where the shell staged a file. */
export interface Staged {
  path: string;
  filename: string;
  bytes: number;
}

/** The shell's part of `__PILL_DESKTOP__` this module uses. */
export interface DesktopFilesApi {
  revealPath(path: string): Promise<unknown>;
  /** `{ outcome: "opened" }`, or `"revealed"` for a file only shown in its file manager; an older shell answers nothing. */
  openDefault(path: string): Promise<unknown>;
  stageDragFile(req: StageRequest): Promise<Staged>;
  startNativeDrag(paths: string[]): Promise<unknown>;
}

type Globals = { __PILL_DESKTOP__?: unknown; __PILL_TEST__?: unknown; __pillDesktopFiles?: unknown; location?: { search?: string } };

const isApi = (v: unknown): v is DesktopFilesApi => {
  if (!v || (typeof v !== "object" && typeof v !== "function")) return false;
  const o = v as Record<string, unknown>;
  return typeof o.revealPath === "function" && typeof o.openDefault === "function" && typeof o.stageDragFile === "function" && typeof o.startNativeDrag === "function";
};

/**
 * The shell's file methods, or null where there are none (a browser, the PWA, a phone or tablet, an older shell) or
 * the shell refuses them (a pop-out window: `files_native` is `main`'s alone).
 */
export function desktopFiles(g: Globals = globalThis as Globals): DesktopFilesApi | null {
  if (isPopoutSearch(g.location?.search ?? "")) return null;
  if (g.__PILL_TEST__ === true && isApi(g.__pillDesktopFiles)) return g.__pillDesktopFiles;
  return isApi(g.__PILL_DESKTOP__) ? g.__PILL_DESKTOP__ : null;
}

/**
 * Whether machine `node` is this computer, in the desktop app (`here`: `useThisComputer(node)`): its files are opened,
 * shown and dragged by the shell itself. A test page (only with `__PILL_TEST__`) may name its own with
 * `__pillDesktopFiles.localNode`.
 */
export function localNodeOr(node: () => string, here: Accessor<boolean>, g: Globals = globalThis as Globals): Accessor<boolean> {
  return () => {
    const n = node();
    if (!n) return false;
    const test = g.__PILL_TEST__ === true ? (g.__pillDesktopFiles as { localNode?: unknown } | undefined)?.localNode : undefined;
    return test === n || here();
  };
}

/** Whether this window is the desktop app with Finder interop: every control below is drawn only then. */
export function desktopFilesAvailable(g?: Globals): boolean {
  return desktopFiles(g) !== null;
}

/**
 * A path the shell can take as it is: absolute on this computer (`/…`, `~/…`, `C:\…`). A path in a thread's folder
 * (`notes/plan.md`) or a file the hub keeps (`att_…`) is not one: those go through the hub.
 */
export function isLocalAbsolutePath(path: string | null | undefined): path is string {
  if (typeof path !== "string" || !path || path.length > 4096) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return path.startsWith("/") || path.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(path);
}

/** The shell's refusal in the app's words. */
export function nativeSaid(err: unknown): string {
  const m = String((err as Error)?.message ?? err ?? "").toLowerCase();
  // An older shell's: a newer one shows a program in its file manager instead.
  if (m.includes("is a program")) return t("filesScreen.native.program");
  if (m.includes("does not exist") || m.includes("not found")) return t("filesScreen.native.notFound");
  if (m.includes("not a regular file") || m.includes("is a folder")) return t("filesScreen.native.notAFile");
  if (m.includes("permission") || m.includes("not allowed")) return t("filesScreen.native.noPermission");
  if (m.includes("too large")) return t("filesScreen.native.tooLargeToDrag");
  return t("filesScreen.native.tryAgain");
}

/**
 * Opens a file on this computer in its default app; what went wrong, or null. One the shell does not hold safe to open
 * (a program, a script, an installer) it shows in the file manager instead, which says so by itself: no fault.
 */
export async function openDefaultLocalFile(path: string): Promise<string | null> {
  const api = desktopFiles();
  if (!api) return t("filesScreen.native.tryAgain");
  if (!isLocalAbsolutePath(path)) return t("filesScreen.native.notFound");
  try {
    await api.openDefault(path);
    return null;
  } catch (err) {
    return nativeSaid(err);
  }
}

/** Shows a file or folder on this computer, selected, in its file manager; what went wrong, or null. */
export async function revealLocalFile(path: string): Promise<string | null> {
  const api = desktopFiles();
  if (!api) return t("filesScreen.native.tryAgain");
  if (!isLocalAbsolutePath(path)) return t("filesScreen.native.notFound");
  try {
    await api.revealPath(path);
    return null;
  } catch (err) {
    return nativeSaid(err);
  }
}

// ------------------------------------------------------------------------------------------------------------ dragging

/** How far the mouse moves, pressed, before a press is a drag rather than a click (CSS px). */
export const DRAG_THRESHOLD_PX = 6;
/** How long a file staged for a drag is reused for the next drag of it. */
export const STAGE_CACHE_MS = 30_000;
/**
 * The most bytes staged from what is read here (`bytes_b64`), and the most a read over the line takes for one (a hub
 * whose stream address the shell cannot fetch): a bigger file is refused before it is read whole, never after.
 */
export const STAGE_B64_MOST = 32 * 1024 * 1024;
/** The click a drag's mouse-up would make is swallowed this long after that mouse-up (the system's drag ends with one). */
const SWALLOW_AFTER_UP_MS = 250;
/** And never longer than this from the drag's start, whatever happens. */
const SWALLOW_MOST_MS = 15_000;

/** Where a staged file's bytes come from: the hub's stream address, or bytes held on this device. */
export type StageFrom = { stream_url: string } | { blob: Blob };

/** How a stage reads: at most `most` bytes over the line, and `stopped` once another drag took its place. */
export interface StageRead {
  most: number;
  stopped: () => boolean;
}

/** What a drag out carries: a file on this computer by its path, or one staged first (only once a drag starts). */
export type DragOut =
  | { kind: "local"; path: string; name?: string }
  | { kind: "stage"; key: string; name: string; from: (read: StageRead) => Promise<StageFrom | null> };

/** The hub's stream address (`/files/stream/<hex>`) on the desktop page's own loopback origin, nothing in it but that. */
export function isStageStreamUrl(url: unknown, page: string | null = typeof location === "undefined" ? null : location.origin): url is string {
  if (typeof url !== "string" || url.length > 512) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || !u.port || u.username || u.password || u.search || u.hash) return false;
    if (page && /^http:\/\/127\.0\.0\.1:\d+$/.test(page) && u.origin !== page) return false;
    return /^\/files\/stream\/[0-9a-f]{16,128}$/.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Where a minted address's bytes come from for staging: a stream address as it is, bytes held here (`held`) as a Blob,
 * else null (a range or a stream a player reads: nothing to stage from here).
 */
export function stageFromAddress(a: { url: string; local: boolean; stream?: boolean } | null | undefined, held: (url: string) => Blob | null): StageFrom | null {
  if (!a) return null;
  if (!a.local) return isStageStreamUrl(a.url) ? { stream_url: a.url } : null;
  if (a.stream) return null;
  const blob = held(a.url);
  return blob ? { blob } : null;
}

/**
 * A staging source from a minted address (`nodeFileAddress`, `keptFileAddress`, `fileAddressOf` with `"attachment"` and
 * the read's `most` and `stopped`): the hub's stream address as it is, or the bytes read over the line, held here only
 * until they are taken (the address let go at once; the Blob stays until staged).
 */
export function mintedStage(mint: (read: StageRead) => Promise<{ url: string; local: boolean; stream?: boolean }>): (read: StageRead) => Promise<StageFrom | null> {
  return (read) =>
    mint(read).then((a) => {
      const from = stageFromAddress(a, localFileOf);
      if (a.local) dropLocalFile(a.url);
      return from;
    });
}

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let out = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) out += String.fromCharCode(...bytes.subarray(i, i + STEP));
  return btoa(out);
}

/** The request the shell is sent for a staged file, or why there is none. */
export async function stageRequest(name: string, from: StageFrom | null): Promise<StageRequest> {
  if (!from) throw new Error("nothing to stage");
  if ("stream_url" in from) return { filename: name, stream_url: from.stream_url };
  if (from.blob.size > STAGE_B64_MOST) throw new Error("too large");
  return { filename: name, bytes_b64: await base64Of(from.blob) };
}

/** Files staged lately, by key: the next drag of one within `STAGE_CACHE_MS` reuses it. */
const staged = new Map<string, { at: number; done: Promise<Staged> }>();
/** The one stage on its way: a new one stops it (its read is told so, and its answer is never used). */
let inFlight: { key: string; stopped: boolean; done?: Promise<Staged> } | null = null;

/** The one stage still on its way, if any. For tests. */
export function stagingNow(): string | null {
  return inFlight && !inFlight.stopped ? inFlight.key : null;
}

/** Stages `src` (or reuses one staged within `STAGE_CACHE_MS`), one at a time; a failure is never kept. */
export function stageCached(api: DesktopFilesApi, src: Extract<DragOut, { kind: "stage" }>, now: number): Promise<Staged> {
  for (const [k, v] of staged) if (now - v.at > STAGE_CACHE_MS) staged.delete(k);
  const kept = staged.get(src.key);
  if (kept) return kept.done;
  if (inFlight) {
    inFlight.stopped = true;
    if (inFlight.done && staged.get(inFlight.key)?.done === inFlight.done) staged.delete(inFlight.key);
  }
  const mine: { key: string; stopped: boolean; done?: Promise<Staged> } = { key: src.key, stopped: false };
  inFlight = mine;
  const live = <T>(v: T): T => {
    if (mine.stopped) throw new Error("superseded");
    return v;
  };
  const done = src
    .from({ most: STAGE_B64_MOST, stopped: () => mine.stopped })
    .then(live)
    .then((from) => stageRequest(src.name, from))
    .then(live)
    .then((req) => api.stageDragFile(req))
    .then((s) => {
      if (!s || typeof s.path !== "string" || !s.path) throw new Error("not staged");
      return live(s);
    });
  mine.done = done;
  staged.set(src.key, { at: now, done });
  const settle = () => {
    if (inFlight === mine) inFlight = null;
  };
  done.then(settle, () => {
    settle();
    if (staged.get(src.key)?.done === done) staged.delete(src.key);
  });
  return done;
}

/** Forgets every file staged here and the one on its way. For tests. */
export function resetStaged(): void {
  staged.clear();
  if (inFlight) inFlight.stopped = true;
  inFlight = null;
}

/** The minimum of a pointer event this module reads. */
export interface PointerLike {
  pointerType: string;
  button: number;
  buttons?: number;
  clientX: number;
  clientY: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  preventDefault?(): void;
  stopPropagation?(): void;
}

/** A handler of ours, as the DOM's listener type takes it. */
type Listener = EventListener;
/** Where the press's moves and release are heard (the window). */
export type ListenTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export interface DragEnv {
  api: DesktopFilesApi;
  target: ListenTarget;
  now(): number;
  /** The key of the file being staged for a drag that already started ("Preparing file…"), or null. */
  onStaging(key: string | null): void;
  /** A drag that could not start, in the app's words. */
  onFail?(name: string, why: string): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(id: unknown): void;
}

/**
 * The drag-out controller: `down` on a press, the rest heard on `target` until the press ends or the drag starts.
 * Returns `dispose`, which lets go of every listener (a row or a screen gone).
 */
export function createDragOut(env: DragEnv) {
  let end: (() => void) | null = null;
  let disarm: (() => void) | null = null;
  const setTimer = env.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = env.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const on = (type: string, fn: (ev: never) => void) => env.target.addEventListener(type, fn as unknown as Listener, true);
  const off = (type: string, fn: (ev: never) => void) => env.target.removeEventListener(type, fn as unknown as Listener, true);

  /**
   * From a drag's start, the click its mouse-up would make is swallowed: the button let go before the file was ready, or
   * the mouse-up the system's drag gives back once it ends (`files_native.rs`). Every click until `SWALLOW_AFTER_UP_MS`
   * after the next mouse-up; never past the next press, nor past `SWALLOW_MOST_MS`.
   */
  const armSwallow = () => {
    disarm?.();
    let after: unknown = null;
    let active = true;
    const eat = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    const upSeen = () => {
      if (after === null) after = setTimer(() => done(), SWALLOW_AFTER_UP_MS);
    };
    const nextPress = () => done();
    let most = setTimer(() => done(), SWALLOW_MOST_MS);
    const done = () => {
      active = false;
      off("click", eat);
      off("pointerup", upSeen);
      off("pointerdown", nextPress);
      clearTimer(most);
      if (after !== null) clearTimer(after);
      if (disarm === done) disarm = null;
    };
    on("click", eat);
    on("pointerup", upSeen);
    on("pointerdown", nextPress);
    disarm = done;
    return () => {
      if (!active || after !== null) return;
      clearTimer(most);
      most = setTimer(() => done(), SWALLOW_MOST_MS);
    };
  };

  const down = (ev: PointerLike, src: DragOut | null | undefined): void => {
    end?.();
    if (!src || ev.pointerType !== "mouse" || ev.button !== 0) return;
    // A modifier asks for something else (a second pick, the system's own menu): never a drag out.
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    const key = src.kind === "local" ? `local:${src.path}` : src.key;
    const name = src.kind === "local" ? (src.name ?? src.path.split(/[\\/]/).pop() ?? "file") : src.name;
    const x = ev.clientX;
    const y = ev.clientY;
    let released = false;
    let started = false;
    const stop = () => {
      off("pointermove", move);
      off("pointerup", up);
      off("pointercancel", cancel);
      env.target.removeEventListener("blur", cancel as unknown as Listener);
      if (end === finish) end = null;
    };
    // Another press, or the screen gone: this one is over, and a file it was staging never starts a drag.
    const finish = () => {
      released = true;
      stop();
    };
    const move = (e: PointerLike) => {
      if (e.pointerType !== "mouse") return;
      // The button let go (a release the page never heard): over, whether or not the drag had started.
      if (e.buttons !== undefined && (e.buttons & 1) === 0) return cancel();
      if (started) {
        e.preventDefault?.();
        return;
      }
      if (Math.hypot(e.clientX - x, e.clientY - y) < DRAG_THRESHOLD_PX) return;
      e.preventDefault?.();
      started = true;
      const refreshSwallow = armSwallow();
      // Staged only now that it is a drag: a click that opens a file never reads it for a drag too.
      const ready: Promise<string> = src.kind === "local" ? Promise.resolve(src.path) : stageCached(env.api, src, env.now()).then((s) => s.path);
      let waiting = true;
      // "Preparing file…" only while a file still stages once the drag has started (never for one already here).
      if (src.kind === "stage")
        queueMicrotask(() => {
          if (waiting && !released) env.onStaging(key);
        });
      ready.then(
        (path) => {
          waiting = false;
          env.onStaging(null);
          stop();
          // Let go before the file was ready: no drag (the system's drag needs the button still down).
          if (released) return;
          return Promise.resolve(env.api.startNativeDrag([path])).then(
            () => refreshSwallow(),
            (err) => env.onFail?.(name, nativeSaid(err)),
          );
        },
        (err) => {
          waiting = false;
          env.onStaging(null);
          stop();
          if (!released) env.onFail?.(name, nativeSaid(err));
        },
      );
    };
    const up = () => {
      released = true;
      if (!started) stop();
      else env.onStaging(null);
    };
    const cancel = () => {
      released = true;
      env.onStaging(null);
      stop();
    };
    on("pointermove", move);
    on("pointerup", up);
    on("pointercancel", cancel);
    env.target.addEventListener("blur", cancel as unknown as Listener);
    end = finish;
  };

  return {
    down,
    dispose() {
      end?.();
      disarm?.();
    },
  };
}

/** A screen's drag out: `down` for a press on a file, and which file stages for a drag now ("Preparing file…"). */
export interface NativeFileDrag {
  /** Whether a drag out is offered here at all (the desktop app with a shell that offers it). */
  available: boolean;
  /** Hand a press to the drag (on `pointerdown`): a no-op where none is offered. */
  down(ev: PointerEvent, src: DragOut | null | undefined): void;
  /** The key of the file staging for a drag that started, or null. */
  staging: Accessor<string | null>;
  /** Binds the drag to an element's own presses (`ref`), for a screen that draws no pointer handler of its own. */
  bind(el: HTMLElement, src: () => DragOut | null | undefined): void;
}

/** The drag out for a screen: one controller for every file it draws, let go with the screen. */
export function useNativeFileDrag(): NativeFileDrag {
  const [staging, setStaging] = createSignal<string | null>(null, { ownedWrite: true });
  const api = desktopFiles();
  if (!api || typeof window === "undefined") return { available: false, down: () => undefined, staging, bind: () => undefined };
  const c = createDragOut({
    api,
    target: window,
    now: () => Date.now(),
    onStaging: (k) => setStaging(k),
    // The toaster loads with the first refusal: a screen rendered on the server never draws one.
    onFail: (name, why) => void import("../kit/Toast").then(({ toast }) => toast({ text: t("filesScreen.native.notDragged", { why, name }), tone: "fault" })),
  });
  onCleanup(() => c.dispose());
  return {
    available: true,
    down: (ev, src) => c.down(ev, src),
    staging,
    bind: (el, src) => el.addEventListener("pointerdown", (ev) => c.down(ev, src())),
  };
}
