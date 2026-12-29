// A metered session's live preview (NI-P4): the screen of a cloud simulator or a cloud browser a thread holds open,
// drawn in the thread's slot row exactly as computer use's preview is (`CuaPreview.tsx`): the same `.cua` grammar, the
// same four forms chosen by the pane's width (`tile`, `wide`, `narrow`, `fold`), the same enlarged view, and the same
// drag on a fine pointer (`useTileDrag`). Fed by `integration_pip` frames alone: the newest is drawn, none is queued, an
// older `seq` is dropped. A device's screen is fitted whole (`object-fit: contain`), upright as the phone draws it.
//
// The sessions themselves, the frames heard and the stops on their way are the store's (`sessionStore.ts`).
//
// A session's live view is framed over the newest frame: a cloud browser's (Browser Use's 60fps viewer,
// `https://live.browser-use.com` alone) and a cloud simulator's (Run Cloud's live H.264 stream, its signed viewer on a
// fleet host, `https://ios-prod-20.run.cloud/?…&embed=1`). Watch-only and inert in the compact forms and an opened fold,
// taken over in the enlarged view by the member's own press. Its whole address (a bearer one) is held in memory alone, as
// the hub sends it (`integration_session_live_url`, a read's `live_url`): never a row, the disk or a log. A page whose
// policy refuses one provider's frame falls back to the picture and `Open live view` for that provider alone.
//
// Run Cloud's viewer speaks through `postMessage`, heard from its own frame and origin alone: its stream's state and
// orientation (`ios-simulator:status`), a signed token that ran out (`ios-simulator:auth-error`: a fresh viewer asked of
// the hub, paced), the session ended (`ios-simulator:session-ended`: the view let go, Take over ended), and its sound
// (`run-cloud:audio-status`), which the enlarged view's Sound pill drives (`run-cloud:audio-control`, to that origin alone).

import { For, Show, createEffect, createMemo, createSignal, flush, onCleanup, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { status } from "../sync";
import { decideLowBandwidth } from "../lowBandwidth";
import { Ic } from "../ui";
import { FOLD_SLOT_PAD, TILE_ROOM_WAITING, fitBand, fits, formFor, switchH, tileEnd, usableGutter, viewportEndRoom } from "./cua";
import type { Band } from "./cua";
import { stepSaid, useTileDrag } from "./CuaPreview";
import { actionWord, failedWord, foldStep, liveEmbedOrigin, liveProviderOf, openableLiveUrl, refreshSpent, runCloudMessage, isDevice, liveEmbedUrl, screenshotCount, isFailed, isPending, kindName, pendingWord, safeLiveUrl, threadScreens } from "./liveSession";
import type { EmbedOpts, SessionRow, ShownFrame } from "./liveSession";
import { clearLiveUrl, deadFixtureViews, framesRefused, harnessEmbedUrl, hearRefusal, hydrateFrames, liveMoved, refreshed, refreshLiveUrl, sessionFixture as fixture, stopSession, useFramesOnWake, useLiveViewRetry, useLiveViewUrl, usePending, useReadFull, useSessionFrames, useSessionRows, viewerEnded } from "./sessionStore";
import { sizesDrawn } from "../appearance/active";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "./cua-preview.css";

// ── The preview ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A device's own shape, its screen's width over its height: its newest picture's (a phone's, a tablet's or a foldable's
 * alike), turned the way up its viewer says it stands. With no picture yet, a tablet's or a phone's by its name; the
 * viewer fits its device whole in any box, so a guess is only ever a little small, never cut.
 */
export function deviceShape(f: Pick<ShownFrame, "width" | "height"> | null, up: "portrait" | "landscape" | null, name: string): number {
  const known = !!f && f.width > 0 && f.height > 0;
  const r = known ? f.width / f.height : /\b(ipad|tablet)\b/i.test(name) ? 0.7 : 0.4615;
  return (up === "portrait" && r > 1) || (up === "landscape" && r < 1) ? 1 / r : r;
}
/** The room an upright Tile takes over the kit's own: its picture 4:5, not 16:10, on the Tile's 192px. */
const TILE_UPRIGHT = 120;

/** What the live view's frame may do: run its viewer, keep its own origin's line, take keys; never navigate this page. */
const LIVE_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";
/** Watched, nothing in it can be pressed, so it has no window to open either. */
const WATCH_SANDBOX = "allow-scripts allow-same-origin allow-forms";

export interface LiveSessionPreviewProps {
  thread: string;
  /** The pane's width and the room between the header and the foot, in px; a coarse pointer; the phone. */
  pane: number;
  room: number;
  coarse: boolean;
  phone: boolean;
  gutter?: number;
  band?: Band;
  onBeforeExpand?: () => void;
  /** Computer use's own preview holds the slot row: this one draws as its bar under it. */
  underCua?: boolean;
  /** The screenshot strip is open for this session. */
  shotsOpen: string | null;
  onShots: (session: string | null) => void;
}

/** A thread's live sessions with a screen, as the preview and the strip read them. */
export function useThreadScreens(thread: Accessor<string>): Accessor<SessionRow[]> {
  const rows = useSessionRows();
  return createMemo(() => threadScreens(rows(), thread()), { equals: (a, b) => a.length === b.length && a.every((r, i) => r === b[i]) });
}

export function LiveSessionPreview(props: LiveSessionPreviewProps): JSX.Element {
  const screens = useThreadScreens(() => props.thread);
  const [picked, setPicked] = createSignal<string | null>(null, { ownedWrite: true });
  // The one shown: the one picked while it is live, else the newest started.
  const current = createMemo(() => {
    const list = screens();
    return list.find((s) => s.id === picked()) ?? list[list.length - 1] ?? null;
  });
  const sessionId = createMemo(() => current()?.id ?? null);
  // The provider's own live view alone, never the page the agent visited. Declared before every rule that reads it
  // (`foldH`, `room`, `asBar`, the drag's switch): an effect or a memo reads them at once.
  const liveUrl = () => openableLiveUrl(safeLiveUrl(current()?.live_url));
  // Its whole live view while the hub holds one (memory alone): what `Open live view` opens, and the frame loads.
  const liveFull = useLiveViewUrl(sessionId);
  const openUrl = () => safeLiveUrl(liveFull()) ?? liveUrl();
  hearRefusal();
  const all = useSessionFrames(sessionId);
  const frame = createMemo(() => all()[all().length - 1] ?? null);
  // The newest frame alone: the strip reads the rest when it opens.
  // Keyed on the session's id alone (a heartbeat never reads again); each view coming up reads the newest fresh.
  createEffect(sessionId, (id) => void (id && hydrateFrames(id, 1, true)));
  // Its strip closed: the tile's own catch-ups and returns read the hub's newest alone (a last frame the line dropped
  // shows); the strip open for it wakes for both.
  const tileWake = createMemo(() => (props.shotsOpen === sessionId() ? null : sessionId()));
  // No live view yet for one that streams: read again a few times, whichever of the two is open.
  const lacking = useLiveViewRetry(current);
  useFramesOnWake(tileWake, 1, lacking);
  const readFull = useReadFull(sessionId);
  const pending = usePending(screens);
  const [minimized, setMinimized] = createSignal(false, { ownedWrite: true });
  const [big, setBig] = createSignal(false, { ownedWrite: true });
  // The phone's fold: opened by hand (`foldOpen`), and stepped aside while its room is gone (`foldSuppressed`, `foldStep`).
  const [foldOpen, setFoldOpen] = createSignal(false, { ownedWrite: true });
  const [foldSuppressed, setFoldSuppressed] = createSignal(false, { ownedWrite: true });
  const foldShown = () => foldOpen() && !foldSuppressed();
  let foldRoom = 0;
  // A tap opens it whatever the room (and holds it open in the room there is), or closes the one shown.
  const tapFold = () => {
    const show = !foldShown();
    foldRoom = props.room;
    setFoldOpen(show);
    setFoldSuppressed(false);
  };
  // The member drives the cloud browser or simulator (the enlarged view alone): off by default, and off again as the
  // view closes, another session or thread is shown, or the session no longer runs.
  const [takeover, setTakeover] = createSignal(false, { ownedWrite: true });
  // A Run Cloud viewer's own word (`postMessage`): its stream drawing, the device's way up, its sound. Reset with the
  // session shown or the thread.
  const [streaming, setStreaming] = createSignal(false, { ownedWrite: true });
  const [orientation, setOrientation] = createSignal<"portrait" | "landscape" | null>(null, { ownedWrite: true });
  const [muted, setMuted] = createSignal(true, { ownedWrite: true });
  const resetDevice = () => {
    setStreaming(false);
    setOrientation(null);
    setMuted(true);
  };
  let bigEl: HTMLDivElement | undefined;
  createEffect(
    () => props.thread,
    (_, was) => {
      if (was === undefined) return;
      setPicked(null);
      setMinimized(false);
      setBig(false);
      setFoldOpen(false);
      setFoldSuppressed(false);
      setTakeover(false);
      resetDevice();
    },
  );
  const active = () => current()?.state === "active";
  // Taken over no more by itself (the session stopped, another shown) while the enlarged view stays: the focus the
  // frame held goes to its Close, never to the page's body.
  const endTakeover = () => {
    if (!untrack(takeover)) return;
    setTakeover(false);
    if (untrack(big)) queueMicrotask(() => bigEl?.querySelector<HTMLElement>(".cua-big-x")?.focus({ preventScroll: true }));
  };
  createEffect(sessionId, (_, was) => void (was !== undefined && (endTakeover(), resetDevice())));
  createEffect(active, (on) => void (!on && endTakeover()));
  const [toEnd, setToEnd] = createSignal<number | undefined>(undefined, { ownedWrite: true });
  const [slotLeft, setSlotLeft] = createSignal<number | undefined>(undefined, { ownedWrite: true });
  let rootEl: HTMLElement | undefined;
  let tileEl: HTMLDivElement | undefined;
  const measureEnd = () => {
    const slot = rootEl?.isConnected ? rootEl.parentElement : null;
    if (!slot || typeof document === "undefined") return;
    if (slot.offsetParent && slot.offsetLeft !== slotLeft()) setSlotLeft(slot.offsetLeft);
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const next = viewportEndRoom(slot.getBoundingClientRect(), vw, getComputedStyle(slot).direction === "rtl");
    if (next !== undefined && next !== toEnd()) setToEnd(next);
  };
  createEffect(
    () => [props.pane, props.gutter, props.band?.left, sessionId()] as const,
    () => void queueMicrotask(measureEnd),
  );
  if (typeof window !== "undefined") {
    window.addEventListener("resize", measureEnd);
    onCleanup(() => window.removeEventListener("resize", measureEnd));
  }
  const gutter = () => usableGutter(props.gutter, toEnd());
  // The reading width decides it too (`formFor` reads `metrics()`).
  const form = createMemo(() => (sizesDrawn(), formFor({ pane: props.pane, coarse: props.coarse, phone: props.phone, gutter: gutter() })));
  const name = () => kindName(current()?.kind ?? "");
  const label = () => current()?.label?.trim() || "";
  const head = () => (label() ? label() : name());
  // A Run Cloud simulator's live view: its viewer speaks `postMessage`, and the enlarged view carries its sound.
  const device = () => isDevice(current()?.kind ?? "");
  // The shape its screen is framed in, picture and stream alike: said once to the stylesheet (`--lsp-ar`), with how round
  // its corners are for its short side (`--lsp-rr`: a phone's, or a tablet's), so the two never stand apart by an edge.
  const shape = createMemo(() => (device() ? deviceShape(frame(), orientation(), head()) : null));
  const shapeVars = (): Record<string, string> => {
    const r = shape();
    return r ? { "--lsp-ar": r.toFixed(4), "--lsp-rr": Math.min(r, 1 / r) < 0.6 ? "0.14" : "0.04" } : {};
  };
  // An upright device's compact stage stands upright too: the Wide strip's always (as tall as it was, half as wide), the
  // Tile's where the pane has the room.
  const upright = createMemo(() => (shape() ?? 1) < 1 && (form() === "wide" || (form() === "tile" && props.room >= TILE_ROOM_WAITING + TILE_UPRIGHT)));
  // The live view a frame loads: Browser Use's viewer or a Run Cloud simulator's (the stand-in's own pages under a test
  // harness), while the session runs and the page's policy lets that provider's; none else, and the picture stands alone.
  // In low-bandwidth mode none is loaded: the newest picture stands, beside `Open live view`. Decided once for each session,
  // so a view someone watches or drives is never taken from under them as the line slows.
  const spares = decideLowBandwidth();
  let sparesOf: string | null = null;
  const spared = () => {
    const id = sessionId();
    if (id !== sparesOf) (sparesOf = id), spares.again();
    return spares() !== false;
  };
  const embedSrc = (opts: EmbedOpts): string | null => {
    if (!active()) return null;
    if (spared()) return null;
    liveMoved();
    const f = fixture();
    const id = sessionId();
    if (f) return id && !deadFixtureViews.has(id) ? harnessEmbedUrl(f.embedUrls?.[id], opts) : null;
    const whole = liveFull();
    const provider = liveProviderOf(whole);
    // Held to the session's own provider: a simulator frames Run Cloud's viewer alone, a browser Browser Use's.
    if (!provider || provider !== (device() ? "run_cloud" : "browser_use") || framesRefused().has(provider)) return null;
    return liveEmbedUrl(whole, opts);
  };
  const embeddable = () => !!embedSrc({ interactive: false });
  // Computer use's fold, opened (`CuaPreview.tsx`), but its foot: the line alone (16px), or on one row with its actions
  // ("Open live view", "Expand", 44px tall) where there are any, 8px under the picture (the row the fold draws on the same
  // rule); and the switch between two or more live 8px over the picture (`.lsp-sw`, a tap tall).
  const foldH = () =>
    Math.round((Math.max(0, props.pane - 32) * 10) / 16) + 12 + FOLD_SLOT_PAD + (openUrl() || embeddable() ? 52 : 24) + (screens().length > 1 ? switchH({ coarse: props.coarse, phone: props.phone }) : 0);
  // The preview's foot holds a row of actions more than computer use's: counted as a stop that waits is. The fold's
  // own height already counts its row (`foldH`).
  const room = () => fits({ form: form(), room: props.room, stopWaits: form() !== "fold", coarse: props.coarse, foldH: foldH() });
  // Fitted whole where the stage is small: a phone, a Tile, a fold. One viewer at a time: none under the enlarged view.
  const watchSrc = () => (big() ? null : embedSrc({ interactive: false, fit: props.phone || form() === "tile" || form() === "fold" }));
  const bigSrc = () => embedSrc({ interactive: takeover(), fit: props.phone });
  // Computer use holds the slot row: its bar under computer use's preview, on the phone too (never two folds).
  const asBar = () => !!props.underCua || (form() !== "fold" && (minimized() || !room()));
  const drag = useTileDrag(
    () => form() === "tile" && !asBar() && !props.coarse,
    () => tileEl,
  );
  createEffect(sessionId, (_, was) => void (was !== undefined && drag.dock()));
  // Turned on its side, or back: the Tile's own size changes, so it docks rather than run past the pane's foot.
  createEffect(upright, (_, was) => void (was !== undefined && drag.dock()));
  const bigBox = () => fitBand(props.band, slotLeft() === undefined ? undefined : { slotLeft: slotLeft()!, pane: props.pane });
  const line = () => stepSaid(frame()?.label || "");
  const stopping = () => {
    const s = current();
    return !!s && isPending(s, pending());
  };
  const failed = () => {
    const s = current();
    return !!s && isFailed(s) && !stopping();
  };
  // A fold opened by hand steps aside while the room goes (the keyboard up, the window shorter), never under the keys, and
  // comes back with it. The pane's own room alone moves it aside: never another session shown, or one more started.
  // Declared after everything `room` reads (`foldH` reads `openUrl` and `embeddable`), as an effect's first run reads it at once.
  createEffect(
    () => ({ open: foldOpen(), fits: room(), room: props.room }),
    (now) => {
      const next = foldStep({ suppressed: untrack(foldSuppressed), room: foldRoom }, now);
      foldRoom = next.room;
      setFoldSuppressed(next.suppressed);
    },
  );
  const failedEl = () => (
    <Show when={failed()}>
      <span class="cua-pill lsp-failed" role="status" title={current()?.error || undefined} aria-label={current()?.error ? t("thread.live.failedWhy", { why: current()!.error! }) : failedWord()}>
        {failedWord()}
      </span>
    </Show>
  );
  // The hub's count: the preview holds the newest frame alone.
  const count = () => screenshotCount(all().length, current()?.frame_count, readFull());
  let opener: HTMLElement | undefined;
  const openBig = (from: HTMLElement) => {
    opener = from;
    props.onBeforeExpand?.();
    measureEnd();
    setBig(true);
    queueMicrotask(() => bigEl?.querySelector<HTMLElement>(".cua-big-x")?.focus({ preventScroll: true }));
  };
  const closeBig = (byHand = true) => {
    setBig(false);
    setTakeover(false);
    if (byHand) flush();
    queueMicrotask(() => opener?.isConnected && opener.focus({ preventScroll: true }));
  };
  createEffect(sessionId, (id) => void (!id && big() && closeBig(false)));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && big() && !e.defaultPrevented) {
      e.preventDefault();
      closeBig();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  }
  const stop = () => (
    <button
      type="button"
      class="btn cua-stop"
      aria-disabled={stopping() ? "true" : undefined}
      aria-busy={stopping() ? "true" : undefined}
      onClick={() => {
        const s = current();
        if (s && !stopping()) stopSession(s);
      }}
    >
      {stopping() ? pendingWord(current()?.kind ?? "") : actionWord(current()?.kind ?? "")}
    </button>
  );
  const shotsBtn = () => (
    <button
      type="button"
      class="btn lsp-shots"
      aria-pressed={props.shotsOpen === sessionId() ? "true" : "false"}
      aria-controls={sessionId() ? `ssp-${sessionId()}` : undefined}
      onClick={() => props.onShots(props.shotsOpen === sessionId() ? null : sessionId())}
    >
      <span class="lsp-shots-t">
        {t("thread.live.screenshots")} <span class="num">({count()})</span>
      </span>
    </button>
  );
  const liveLink = () => (
    <Show when={openUrl()}>
      {(u) => (
        <a class="btn lsp-live" href={u()} target="_blank" rel="noopener noreferrer">
          {t("thread.live.openView")}
        </a>
      )}
    </Show>
  );
  // One tab stop; the arrows move along it, as a radio group's do.
  const onSwitchKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const list = screens();
    const at = list.findIndex((s) => s.id === sessionId());
    const next = list[(at + step + list.length) % list.length];
    if (!next) return;
    setPicked(next.id);
    const group = e.currentTarget as HTMLElement;
    queueMicrotask(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
  const switcher = () => (
    <Show when={screens().length > 1}>
      <div class="lsp-sw" role="radiogroup" aria-label={t("thread.live.sessions")} onKeyDown={onSwitchKey}>
        <For each={screens()} keyed={(s) => s.id}>
          {(s) => (
            <button
              type="button"
              role="radio"
              class="lsp-sw-b"
              aria-checked={s().id === sessionId() ? "true" : "false"}
              tabindex={s().id === sessionId() ? 0 : -1}
              title={s().label || undefined}
              onClick={() => setPicked(s().id)}
            >
              {kindName(s().kind)}
            </button>
          )}
        </For>
      </div>
    </Show>
  );
  // The live view, watched: inert and passed through (a Tile's click still expands, its drag still moves it), over the
  // newest picture, which stands in until the viewer draws and wherever it may not.
  const watchFrame = () => (
    <Show when={watchSrc()} keyed>
      {(src) => (
        <div class="lsp-live-wrap" inert data-device={device() ? "" : undefined} data-streaming={device() && streaming() ? "" : undefined}>
          <iframe ref={(el) => (liveFrame = el)} class="lsp-frame" src={src} title={t("thread.live.view", { name: head() })} tabindex="-1" sandbox={WATCH_SANDBOX} referrerpolicy="no-referrer" allow="autoplay" />
        </div>
      )}
    </Show>
  );
  const picture = (cls: string, live?: () => JSX.Element) => (
    <div class={cls} data-device={device() ? "" : undefined} data-orientation={device() ? (orientation() ?? undefined) : undefined} style={shapeVars()}>
      <Show when={frame()} fallback={<span class="cua-none q">{t("thread.cua.noPicture")}</span>}>
        {(f) => <img class="cua-img" src={f().src} width={f().width} height={f().height} alt={t("thread.live.screen", { name: name() })} draggable="false" />}
      </Show>
      {live?.()}
    </div>
  );
  // The frame drawn now (one viewer at a time): the one whose `postMessage` is heard, and told of the sound.
  let liveFrame: HTMLIFrameElement | undefined;
  const shownSrc = () => (big() ? bigSrc() : watchSrc());
  const liveOrigin = () => liveEmbedOrigin(shownSrc());
  // A Run Cloud viewer's word, from its own frame and origin alone, while it is drawn.
  // A viewer let go: Take over ended, and the focus it or the enlarged view's tools held goes to Close, never the body.
  const letGo = (id: string) => {
    const held = untrack(big) && !!bigEl && !!document.activeElement && bigEl.contains(document.activeElement);
    clearLiveUrl(id);
    endTakeover();
    resetDevice();
    if (held) queueMicrotask(() => bigEl?.querySelector<HTMLElement>(".cua-big-x")?.focus({ preventScroll: true }));
  };
  const onViewer = (e: MessageEvent) => {
    const el = liveFrame;
    if (!el?.isConnected || e.source !== el.contentWindow || !untrack(device)) return;
    const origin = untrack(liveOrigin);
    if (!origin || e.origin !== origin) return;
    const said = runCloudMessage(e.data);
    const id = untrack(sessionId);
    if (!said || !id) return;
    if (said.type === "status") {
      setStreaming(said.streaming);
      if (said.orientation) setOrientation(said.orientation);
    } else if (said.type === "auth-error") {
      const src = untrack(shownSrc);
      // Asked again while it may be; an ask that brought nothing new, or every ask for this address spent: the picture
      // alone. Another session shown by the time it is known: the dead address alone let go, its own view left as it is.
      const noNew = () => (untrack(sessionId) === id ? letGo(id) : clearLiveUrl(id));
      if (src && !refreshLiveUrl(id, src, noNew) && refreshSpent(refreshed.get(id), src)) letGo(id);
    } else if (said.type === "ended") {
      // The viewer is over: let go (the picture shown), and the hub asked, so it ends the session or gives a new one.
      letGo(id);
      viewerEnded(id);
    } else setMuted(said.muted);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("message", onViewer);
    onCleanup(() => window.removeEventListener("message", onViewer));
  }
  // The sound, on or off: told to the viewer's own origin alone, never `"*"`.
  const toggleSound = () => {
    const origin = liveOrigin();
    const to = liveFrame?.isConnected ? liveFrame.contentWindow : null;
    if (!origin || !to) return;
    const next = !muted();
    to.postMessage({ type: "run-cloud:audio-control", muted: next }, origin);
    setMuted(next);
  };
  // Each frame loaded anew (watched or taken over, compact or enlarged, a fresh viewer) starts silent and not yet drawing,
  // as its viewer does: never a pill that says sound the new frame does not play. A memo, so only a new frame says so: an
  // effect runs again whenever what it reads is read again (a heartbeat of the session's row, a pane resized), and the
  // same frame, still playing, would be called silent.
  const loaded = createMemo(() => `${big() ? 1 : 0}|${takeover() ? 1 : 0}|${shownSrc() ?? ""}`);
  createEffect(loaded, (_, was) => void (was !== undefined && (setMuted(true), setStreaming(false))));
  // The enlarged view's live view: watched (inert) by default; taken over, the member's own pointer, keys and paste,
  // focused as it comes. A new frame each way (its switches and its permissions are its loading's), never top navigation:
  // switched as Take over is pressed even where its address stays the same (Run Cloud's viewer takes no switches).
  // Focused once a frame (a memo, as `loaded`): a heartbeat never takes the keys back from the composer.
  let bigFrame: HTMLIFrameElement | undefined;
  const driven = createMemo(() => (big() && takeover() ? bigSrc() : null));
  createEffect(driven, (src) => void (src && queueMicrotask(() => bigFrame?.isConnected && bigFrame.focus({ preventScroll: true }))));
  const bigLive = () => (
    <Show when={bigSrc()} keyed>
      {(src) => (
        <>
          {takeover() ? (
            <div class="lsp-live-wrap" data-takeover="" data-device={device() ? "" : undefined} data-streaming={device() && streaming() ? "" : undefined}>
              <iframe ref={(el) => ((bigFrame = el), (liveFrame = el))} class="lsp-frame" src={src} title={t("thread.live.viewTaken", { name: head() })} sandbox={LIVE_SANDBOX} referrerpolicy="no-referrer" allow="autoplay; clipboard-read; clipboard-write" />
            </div>
          ) : (
            <div class="lsp-live-wrap" inert data-device={device() ? "" : undefined} data-streaming={device() && streaming() ? "" : undefined}>
              <iframe ref={(el) => (liveFrame = el)} class="lsp-frame" src={src} title={t("thread.live.view", { name: head() })} tabindex="-1" sandbox={WATCH_SANDBOX} referrerpolicy="no-referrer" allow="autoplay" />
            </div>
          )}
        </>
      )}
    </Show>
  );
  const takeoverBtn = () => (
    <Show when={embeddable()}>
      <button type="button" class="btn lsp-takeover" aria-pressed={takeover() ? "true" : "false"} onClick={() => setTakeover(!takeover())}>
        {t("thread.live.takeOver")}
      </button>
    </Show>
  );
  // A simulator's sound (Run Cloud's viewer, the enlarged view alone): off until the member turns it on. One word, its
  // state in `aria-pressed` alone (pressed: sound on), as Take over says its own.
  const soundBtn = () => (
    <Show when={device() && bigSrc()}>
      <button type="button" class="btn lsp-audio" aria-pressed={muted() ? "false" : "true"} onClick={toggleSound}>
        <Ic i={muted() ? "i-speak-off" : "i-speak"} class="ic s" />
        <span>{t("thread.live.sound")}</span>
      </button>
    </Show>
  );
  return (
    <Show when={current()}>
      <Show
        when={form() !== "fold" || props.underCua}
        fallback={
          // Closed until the member opens it: a tap opens it whatever the room (the fold rule decides nothing by itself).
          <div class="cua cua-fold lsp" ref={(el) => (rootEl = el)} data-open={foldShown() ? "" : undefined}>
            <div class="cua-fh">
              <button type="button" class="cua-fb" aria-expanded={foldShown() ? "true" : "false"} aria-label={t(foldShown() ? "thread.cua.foldHide" : "thread.cua.foldShow", { name: head() })} onClick={tapFold}>
                <Ic i="i-cloud" class="ic s" />
                <span class="cua-ft">
                  <span class="one">{name()}</span>
                  <Show when={label() && label() !== name()}>
                    <span class="one q">{label()}</span>
                  </Show>
                </span>
              </button>
              {failedEl()}
              {/* The screenshots are always in reach, the fold open or not. */}
              {shotsBtn()}
              {stop()}
            </div>
            <Show when={foldShown()}>
              {switcher()}
              {picture("cua-pic cua-pic-f", watchFrame)}
              <div class="lsp-foot">
                <Show when={line()}>
                  <p class="cua-line one q">{line()}</p>
                </Show>
                <Show when={openUrl() || embeddable()}>
                  <div class="lsp-acts">
                    {liveLink()}
                    <Show when={embeddable()}>
                      <button type="button" class="btn lsp-expand" aria-haspopup="dialog" aria-expanded={big() ? "true" : "false"} onClick={(e) => openBig(e.currentTarget)}>
                        {t("thread.live.expand")}
                      </button>
                    </Show>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        }
      >
        <Show
          when={!asBar()}
          fallback={
            <div class="cua cua-bar lsp" role="group" aria-label={t("thread.live.sessionOf", { name: name() })} ref={(el) => (rootEl = el)}>
              <Ic i="i-cloud" class="ic s" />
              <span class="cua-h one">{head()}</span>
              {failedEl()}
              <Show when={minimized() && room() && !props.underCua}>
                <button type="button" class="ib cua-max" aria-label={t("thread.cua.showPreview")} title={t("thread.cua.showPreview")} onClick={() => setMinimized(false)}>
                  <Ic i="i-full" class="ic s" />
                </button>
              </Show>
              {shotsBtn()}
              {stop()}
            </div>
          }
        >
          <div
            class="cua cua-pv lsp"
            data-form={form()}
            role="group"
            aria-label={t("thread.live.sessionOf", { name: name() })}
            inert={big() ? true : undefined}
            ref={(el) => ((rootEl = el), (tileEl = el))}
            style={form() === "tile" ? { "inset-inline-end": `${tileEnd(gutter() ?? 0)}px`, ...drag.style(), ...shapeVars() } : shapeVars()}
            data-upright={upright() ? "" : undefined}
            data-moved={drag.moved() ? "" : undefined}
            data-dragging={drag.dragging() ? "" : undefined}
          >
            <div class="cua-hd" data-grab={form() === "tile" && !props.coarse ? "" : undefined} onPointerDown={drag.onPointerDown} onDblClick={() => drag.dock()}>
              <span class="cua-h one" title={head()}>
                {head()}
              </span>
              {failedEl()}
              <span class="cua-tools">
                <Show when={drag.moved()}>
                  <button type="button" class="ib cua-dock" aria-label={t("thread.cua.dock")} title={t("thread.cua.dock")} onClick={() => drag.dock()}>
                    <Ic i="i-beside" class="ic s" />
                  </button>
                </Show>
                <button type="button" class="ib cua-min" aria-label={t("thread.cua.minimize")} title={t("thread.cua.minimize")} onClick={() => setMinimized(true)}>
                  <Ic i="i-small" class="ic s" />
                </button>
              </span>
            </div>
            {switcher()}
            <div class="lsp-stage">
              <button type="button" class="cua-open" aria-label={t("thread.live.expandScreen", { name: name() })} aria-haspopup="dialog" aria-expanded={big() ? "true" : "false"} onClick={(e) => openBig(e.currentTarget)}>
                {picture("cua-pic")}
              </button>
              {watchFrame()}
            </div>
            <div class="cua-ft2">
              <Show when={line()}>
                <span class="cua-line one q" title={line()}>
                  {line()}
                </span>
              </Show>
              <div class="lsp-acts">
                {shotsBtn()}
                {liveLink()}
                {stop()}
              </div>
            </div>
          </div>
        </Show>
      </Show>
      <Show when={big()}>
        <div
          class="cua-big lsp-big"
          role="dialog"
          aria-modal="false"
          aria-label={t("thread.live.screen", { name: name() })}
          ref={(el) => (bigEl = el)}
          style={bigBox() ? { left: `${bigBox()!.left}px`, width: `${bigBox()!.width}px`, height: `${bigBox()!.height}px` } : undefined}
        >
          <div class="cua-hd">
            <span class="cua-h one" title={head()}>
              {head()}
            </span>
            {failedEl()}
            <span class="cua-tools">
              {soundBtn()}
              {takeoverBtn()}
              {liveLink()}
              {stop()}
              <button type="button" class="ib cua-big-x" aria-label={t("thread.cua.closeBig")} title={t("thread.cua.closeBig")} onClick={() => closeBig()}>
                <Ic i="i-x" class="ic s" />
              </button>
            </span>
          </div>
          {picture("cua-pic cua-pic-big", bigLive)}
        </div>
      </Show>
    </Show>
  );
}
