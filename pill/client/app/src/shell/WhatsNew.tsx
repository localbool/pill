// What's New (UNIFIED_SPEC 7.1, slice S10): what changed since the member last looked, as one update however many
// releases it spans. On load, once the hub is reached and the member's row is in, the hub's feed (`GET
// /whats-new.json`) is read and composed (`whatsNewLogic.ts`): a first start is marked seen without a word, an update
// opens the kit's sheet, "What's new", once by itself: a centred window on the desktop, from the foot on the phone. It
// holds the start of its release's page (its title or "Highlights", its summary and its first four highlights) and one
// action, "See all changes", that opens the rest: `#/settings/updates/whats-new`, or, while a release is on offer, which
// that page leads with, the sheet's own release at its version's address. It never comes up over an open
// sheet or confirm, nor while the member types: it waits until neither holds. Closing it or opening the page marks it
// seen, on this device at once and as `member.whats_new_seen`, so every other device of the member's stays quiet too,
// and one open elsewhere closes. Settings opens it again (`openWhatsNew`): the newest release, with the rest of its
// notes and the ones before it folded under them. Through a pill.link relay, where the hub has no address to fetch
// from, the same feed is the line's `release.whats_new` read. A hub with no feed shows nothing on load; opened by
// hand, the app's own copy of its track's notes (`whats-new-<channel>.json`) stands in.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Btn, Sheet } from "../kit";
import { useModel } from "../model";
import { updateFields } from "../fleet/data";
import type { UpdateAvailable } from "../fleet/data";
import { plainVersion } from "../fleet/words";
import { read, send, status, useRow } from "../sync";
import { Ic, str } from "../ui";
import { HUB_KEY } from "./link";
import { isTypingActive, typingIn } from "./typing";
import { FEED_MS, compareVersions, composeWhatsNew, dayLabel, liveFeed, newerVersion, normalizeVersion, readFeed, releaseHeadline, releaseNotes, seenKey, stampUpdatedFrom, subtitle, takeUpdatedFrom, vLabel } from "./whatsNewLogic";
import type { ComposedSection, ReleaseChannel, WhatsNewFeedResponse, WhatsNewOutcome, WhatsNewRelease, WhatsNewView } from "./whatsNewLogic";
// The sheet's own rules (`.wnx-*`), whoever loads first (M-5).
import "./sync.css";

/** The app version this bundle was built as (`vite.config.ts`), or empty. */
declare const __PILL_APP_VERSION__: string;
const builtAs = typeof __PILL_APP_VERSION__ === "string" ? __PILL_APP_VERSION__ : "";

/** The version this page ran before an update reloaded it: read once, as the app starts, and cleared. */
const updatedFrom = takeUpdatedFrom();

/** What this page runs: the version it was built as, else the first the hub said it runs. */
let running: string | null = normalizeVersion(builtAs);
/** Said just before a reload into a newer app (`Update.tsx`, `Updating.tsx`): the page that comes back knows it updated. */
export function stampReload(): void {
  stampUpdatedFrom(running);
}

/**
 * What this page runs, for the tests: said when neither the build nor the hub has (a demo hub that never looked for
 * a release), so the reload's handoff can be read.
 */
export function assumeRunning(version: string): void {
  running ??= normalizeVersion(version);
}

/**
 * What is on screen: the view (none for a track with no notes yet), its track, whether it opened by itself on load,
 * the version that runs as it opened (null when unknown), and the synced mark as it opened.
 */
type Open = { view: WhatsNewView | null; channel: ReleaseChannel; auto: boolean; current: string | null; syncedAt: string | null };
const [shown, setShown] = createSignal<Open | null>(null, { ownedWrite: true });
/** The member the modal marks as seen, and what the synced row says: set by the host once known. */
let who: { member: string; synced: () => string | null } | null = null;
/** `member.whats_new_seen` as sent from here, in order: for the tests. */
export const seenSent: string[] = [];

// ------------------------------------------------------------------ the feed

/**
 * The hub's address over plain HTTP: the line's own, or this page's when the config does not read. Null through a
 * pill.link relay: the hub is not reached over HTTP there, and the page's own host serves the app alone.
 */
function hubBase(): string | null {
  try {
    const c = JSON.parse(localStorage.getItem(HUB_KEY) ?? "null") as { url?: string; mode?: string } | null;
    if (c?.mode === "relay") return null;
    if (c?.url) {
      const u = new URL(c.url);
      u.protocol = u.protocol === "wss:" ? "https:" : u.protocol === "ws:" ? "http:" : u.protocol;
      return u.origin;
    }
  } catch {
    // A config that does not read: this page's own address.
  }
  return location.origin;
}

/** JSON at an address, or null: a 404, a page where JSON should be (a static host's fallback), offline, too slow. */
async function json(at: string | URL): Promise<unknown> {
  try {
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(FEED_MS) : undefined;
    const res = await fetch(at, { cache: "no-store", ...(signal ? { signal } : {}) });
    if (!res.ok || /^text\/html\b/i.test(res.headers.get("content-type") ?? "")) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * The hub's feed, or null: a hub from before What's New has none, and that is not worth a word. Over HTTP at its
 * address, or through a relay over the line (`release.whats_new`).
 */
export async function hubFeed(): Promise<WhatsNewFeedResponse | null> {
  return liveFeed(hubBase(), { http: json, relay: () => read("release.whats_new", {}) });
}

/** The app's own copy of a track's notes, built beside it (`whats-new-<channel>.json`). */
async function bundledFeed(channel: ReleaseChannel): Promise<WhatsNewFeedResponse | null> {
  const f = readFeed(await json(new URL(`whats-new-${channel}.json`, document.baseURI)));
  return f ? { ...f, channel } : null;
}

// ------------------------------------------------------------------ seen

function localSeen(member: string): string | null {
  try {
    return normalizeVersion(localStorage.getItem(seenKey(member)));
  } catch {
    return null;
  }
}

/** What the member has seen: this device's mark or the synced row's, whichever is newer. */
function lastSeen(): string | null {
  if (!who) return null;
  return newerVersion(localSeen(who.member), who.synced());
}

/** Marks a version seen: on this device now, and for every device of the member's, once it is newer than the row's. */
function markSeen(version: string | null): void {
  const v = normalizeVersion(version);
  if (!v || !who) return;
  const kept = newerVersion(localSeen(who.member), v);
  try {
    if (kept) localStorage.setItem(seenKey(who.member), kept);
  } catch {
    // Storage refused: the synced mark still goes.
  }
  // The synced row has it already (or a newer one): nothing to send.
  const synced = who.synced();
  if (synced && compareVersions(synced, v) >= 0) return;
  seenSent.push(v);
  try {
    void send("member.whats_new_seen", { version: v }).answer.catch(() => {});
  } catch {
    // Not started: this device's mark holds until the next load sends it again.
  }
}

/** Sends a mark this device already keeps. */
function resend(version: string): void {
  seenSent.push(version);
  try {
    void send("member.whats_new_seen", { version }).answer.catch(() => {});
  } catch {
    // Not started: the next load tries again.
  }
}

// ------------------------------------------------------------------ opening and closing

/** The address of the page that holds every change: the sheet's one action. */
export const WHATS_NEW_PAGE = "#/settings/updates/whats-new";

/**
 * Where "See all changes" of a sheet showing `version` leads: the page, unless a release on offer with notes would lead
 * it (`settings/Updates.tsx`, WhatsNewPage); then the sheet's own release, by its version.
 */
export function changesPage(version: string | null | undefined, offer: Pick<UpdateAvailable, "version" | "notes"> | null): string {
  const leads = !!version && !!offer && plainVersion(offer.version) !== plainVersion(version) && releaseNotes(offer.notes ?? "").length > 0;
  return leads ? `${WHATS_NEW_PAGE}/${normalizeVersion(version) ?? version}` : WHATS_NEW_PAGE;
}

/** A window open over the page: a sheet, a confirm, a dialog (read by `Update.tsx` and `thread/Composer.tsx` too). */
export const MODAL = '[aria-modal="true"], [role="dialog"], [role="alertdialog"], dialog[open]';
const shownNow = (el: Element): boolean => (el instanceof HTMLElement ? (el.checkVisibility?.() ?? el.getClientRects().length > 0) : true);

/**
 * The member's hand on the page (Review 2, R-1): a pointer held down (a press, a drag, a scroll by touch) and the
 * moment after the last press or key. A sheet never comes up under a finger or a key mid-press, where the press would
 * land on it. A press held past `PRESS_MOST` no longer holds (a release the page never heard, outside the window).
 */
export const INPUT_QUIET_MS = 1_000;
const PRESS_MOST = 30_000;
const pressed = new Map<number, number>();
let lastInput = -Infinity;
function inputDown(e: Event): void {
  lastInput = Date.now();
  if (e.type === "pointerdown") pressed.set((e as PointerEvent).pointerId ?? 0, lastInput);
}
function inputUp(e: Event): void {
  pressed.delete((e as PointerEvent).pointerId ?? 0);
  lastInput = Date.now();
  // Released: the update that waits is tried again once the hand has been still a moment.
  if (waiting) setTimeout(tryWaiting, INPUT_QUIET_MS);
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  for (const t of ["pointerdown", "keydown"]) document.addEventListener(t, inputDown, { capture: true, passive: true });
  for (const t of ["pointerup", "pointercancel"]) document.addEventListener(t, inputUp, { capture: true, passive: true });
}
function pressing(now = Date.now()): boolean {
  for (const [id, at] of pressed) if (now - at > PRESS_MOST) pressed.delete(id);
  return pressed.size > 0 || now - lastInput < INPUT_QUIET_MS;
}

/**
 * Why the update may not come up by itself now, or null: a sheet or confirm open, the member typing (a field with
 * the focus, or the phone's keyboard up), or pressing (a pointer down, or a press or key a moment ago). Waited out,
 * never dropped.
 */
export function whatsNewHeld(): "sheet" | "typing" | "pressing" | null {
  if (typeof document === "undefined") return null;
  if ([...document.querySelectorAll(MODAL)].some(shownNow)) return "sheet";
  if (isTypingActive(document) || document.documentElement.hasAttribute("data-u-kb")) return "typing";
  if (pressing()) return "pressing";
  return null;
}

/** The update shown on load, while it waits for the page to be free. */
let waiting: Open | null = null;
let waitTimer: ReturnType<typeof setInterval> | null = null;
function stopWaiting(): void {
  if (waitTimer !== null) clearInterval(waitTimer);
  waitTimer = null;
  if (typeof document !== "undefined") document.removeEventListener("focusout", focusLeft, true);
}
/**
 * The focus left something. While it moves, the page holds it nowhere (`document.activeElement` is the body), so the
 * check waits a moment for it to land (P2-2): tabbing from one field to the next, or pressing a link while a field
 * has the focus, never puts the sheet up between the two. A move into a field the member types in is still typing.
 */
function focusLeft(e: Event): void {
  if (typingIn((e as FocusEvent).relatedTarget)) return;
  setTimeout(tryWaiting, 0);
}
/** Puts up the update that waits, once nothing holds it. */
function tryWaiting(): void {
  if (!waiting || shown()) return;
  if (whatsNewHeld()) return;
  const next = waiting;
  waiting = null;
  stopWaiting();
  setShown(next);
}

function present(outcome: WhatsNewOutcome, channel: ReleaseChannel, auto: boolean, current: string | null, from?: HTMLElement | null): void {
  if (outcome.kind !== "show" && outcome.kind !== "empty") return;
  // The kit's sheet finds what opened it, and gives it the focus back (`from` is that control, when known).
  void from;
  const syncedAt = who?.synced() ?? null;
  const open: Open = outcome.kind === "show" ? { view: outcome.view, channel: outcome.view.channel, auto, current, syncedAt } : { view: null, channel, auto, current, syncedAt };
  if (!auto) {
    // Asked for by hand: it opens now, and anything still waiting is this.
    waiting = null;
    stopWaiting();
    setShown(open);
    return;
  }
  // By itself: never over an open sheet or confirm, nor while the member types. It waits until neither holds.
  waiting = open;
  if (!whatsNewHeld()) return void tryWaiting();
  if (waitTimer === null) {
    waitTimer = setInterval(tryWaiting, 1_000);
    document.addEventListener("focusout", focusLeft, true);
  }
}

/** The track the workspace follows, as the host last read it. */
let track: () => ReleaseChannel = () => "stable";
/** The version the hub runs now, as the host last read it (the workspace row's), else this page's. */
let hubRunning: () => string | null = () => running;

/**
 * Opens What's New from Settings: the newest release of the hub's feed (or the app's own copy of the track's notes),
 * with the earlier ones folded. `feed`: a stand-in, for the tests and the layout lint.
 */
export async function openWhatsNew(feed?: unknown, from?: HTMLElement | null): Promise<void> {
  const opener = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const f = feed !== undefined ? readFeed(feed) : ((await hubFeed()) ?? (await bundledFeed(track())));
  const channel = f?.channel ?? track();
  // What runs: the feed's word, else the hub's (a bundled feed names none). Nothing newer is shown or marked.
  const current = normalizeVersion(f?.current_version || hubRunning());
  present(f ? composeWhatsNew(f, { mode: "manual", currentVersion: current }) : { kind: "empty", channel }, channel, false, current, opener);
}

/**
 * Closes it, marking what it showed as seen: always for the update shown on load, and for one opened by hand only when
 * it is known to run (never a release found and not installed). `mark: false`: closed because another of the
 * member's devices or tabs dismissed it.
 */
export function closeWhatsNew(mark = true): void {
  const s = shown();
  if (!s) {
    // Dismissed on another device before it came up here: it never does.
    if (!mark && waiting) (waiting = null), stopWaiting();
    return;
  }
  setShown(null);
  if (mark && s.view && (s.auto || (s.current && compareVersions(s.view.version, s.current) <= 0))) markSeen(s.view.version);
}

/** Whether the update shown on load waits for the page to be free: for the tests. */
export const whatsNewWaiting = (): boolean => waiting !== null;
/** Whether the sheet is up, and whether it came up by itself: for the tests. */
export const whatsNewShown = (): { auto: boolean } | null => {
  const s = shown();
  return s ? { auto: s.auto } : null;
};

/**
 * The decision on load, for a feed: shown, marked seen silently, or nothing. `opts.updatedFrom` stands in for the
 * reload's handoff and `opts.lastSeen` for what the member has seen (the tests and the layout lint). What it decided,
 * by kind.
 */
export function autoWhatsNew(feed: unknown, opts: { updatedFrom?: string | null; lastSeen?: string | null; currentVersion?: string | null } = {}): WhatsNewOutcome["kind"] | "unread" {
  const f = readFeed(feed);
  if (!f) return "unread";
  const outcome = composeWhatsNew(f, { mode: "auto", lastSeen: opts.lastSeen === undefined ? lastSeen() : opts.lastSeen, updatedFrom: opts.updatedFrom === undefined ? updatedFrom : opts.updatedFrom, currentVersion: opts.currentVersion ?? null });
  if (outcome.kind === "seed_silent") markSeen(outcome.markVersion);
  else if (outcome.kind === "show") present(outcome, f.channel, true, outcome.view.version);
  return outcome.kind;
}

/** What the member has seen, here and synced: for the tests. */
export const seenNow = (): { local: string | null; synced: string | null } => ({ local: who ? localSeen(who.member) : null, synced: who?.synced() ?? null });

// ------------------------------------------------------------------ the sheet

function Items(props: { items: Array<{ id: string; title: string; description: string }> }): JSX.Element {
  return (
    <ul class="wnx-is">
      <For each={props.items}>
        {(item) => (
          <li data-item={item.id}>
            <b>{item.title}</b>
            <Show when={item.description}>
              <span>{item.description}</span>
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** A section of the rest of the notes, folded: shown only when Settings opens the sheet by hand. */
function Folded(props: { title: string; count: number; unit: [string, string]; children: JSX.Element }): JSX.Element {
  return (
    <details class="wnx-s">
      <summary>
        <span class="wnx-st">{props.title}</span>
        <span class="wnx-n num">
          <span aria-hidden="true">{props.count}</span>
          <span class="u-sr">{`, ${props.count} ${props.count === 1 ? props.unit[0] : props.unit[1]}`}</span>
        </span>
        <Ic i="i-chev" class="u-ic wnx-cv" />
      </summary>
      <div class="wnx-sb">{props.children}</div>
    </details>
  );
}

/** A release before the newest: as it was published. */
function Earlier(props: { release: WhatsNewRelease }): JSX.Element {
  const r = () => props.release;
  const items = () => [...r().highlights, ...r().sections.flatMap((s) => s.items)].filter((item, i, list) => list.findIndex((x) => x.id === item.id) === i);
  return (
    <li class="wnx-er" data-version={r().version}>
      <p class="wnx-erh">
        <b class="num">{vLabel(r().version)}</b>
        <Show when={dayLabel(r().released_at)}>
          <span>{dayLabel(r().released_at)}</span>
        </Show>
      </p>
      <Show when={r().title}>
        <p class="wnx-ert">{releaseHeadline(r().title)}</p>
      </Show>
      <Show when={r().summary}>
        <p class="wnx-q">{r().summary}</p>
      </Show>
      <Show when={items().length}>
        <Items items={items()} />
      </Show>
    </li>
  );
}

function Body(props: { open: Open }): JSX.Element {
  const v = () => props.open.view;
  const sub = () => (v() ? subtitle(v()!) : "");
  return (
    <div class="wnx" data-auto={props.open.auto ? "" : undefined}>
      <p class="wnx-tag">
        <Show when={v()}>
          <span class="wnx-v num">{vLabel(v()!.version)}</span>
        </Show>
        <Show when={props.open.channel === "redpill"}>
          <span class="u-chip wnx-track">Redpill</span>
        </Show>
        <Show when={sub()}>
          <span class="wnx-sub">{sub()}</span>
        </Show>
      </p>
      <Show when={v()} fallback={<p class="wnx-sum">No release notes yet for this track.</p>}>
        {(view) => (
          <>
            <h3 class="wnx-h">{releaseHeadline(view().title) || "Highlights"}</h3>
            <Show when={view().summary}>
              <p class="wnx-sum">{view().summary}</p>
            </Show>
            <Show when={view().highlights.length}>
              <Items items={view().highlights} />
            </Show>
            {/* By hand, from Settings: the rest of the notes too, folded by section, then the releases before it. */}
            <Show when={!props.open.auto}>
              <Show when={view().sections.length}>
                <div class="wnx-ss">
                  <For each={view().sections}>
                    {(sec) => (
                      <Folded title={sec.title} count={sec.count} unit={["item", "items"]}>
                        <Items items={sec.items} />
                      </Folded>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={view().earlierReleases.length}>
                <Folded title="Earlier updates" count={view().earlierReleases.length} unit={["release", "releases"]}>
                  <ul class="wnx-ers">
                    <For each={view().earlierReleases}>{(r) => <Earlier release={r} />}</For>
                  </ul>
                </Folded>
              </Show>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

/**
 * Mounted once, in the app's frame: decides on load whether the update is shown, and draws the sheet when it is (or
 * when Settings opens it).
 */
export function WhatsNewHost(): JSX.Element {
  const m = useModel();
  const me = useRow("member", () => status()?.member ?? null);
  const synced = () => normalizeVersion(str((me() as Row | null | undefined)?.whats_new_seen));
  createEffect(
    () => ({ member: status()?.member ?? null, row: me() }),
    ({ member }) => {
      who = member ? { member, synced } : null;
    },
  );
  const channel = createMemo<ReleaseChannel>(() => (str(m.workspace()?.release_channel) === "redpill" ? "redpill" : "stable"));
  track = channel;
  hubRunning = () => normalizeVersion(str(m.workspace()?.hub_version)) ?? running;
  // Dismissed on another device or tab while the update shown on load is open (or waits) here: it closes here too.
  createEffect(synced, (now) => {
    const s = shown() ?? waiting;
    if (!s?.auto || !s.view || !now || now === s.syncedAt) return;
    if (compareVersions(now, s.view.version) >= 0) closeWhatsNew(false);
  });
  // What runs, if the build did not say: the first version the hub says it runs, kept for the reload's handoff.
  createEffect(
    () => str(m.workspace()?.hub_version),
    (v) => {
      if (!running && v) running = normalizeVersion(v);
    },
  );
  // Once per load: the hub reached, the copy caught up, the member's row in.
  let decided = false;
  createEffect(
    () => {
      const s = status();
      return { ready: !!s && s.line === "open" && s.caughtUp && !!s.member, row: me() };
    },
    ({ ready, row }) => {
      if (decided || !ready || row === undefined) return;
      decided = true;
      // A mark this device kept that never reached the member's row (refused, or the line dropped): sent again.
      if (who) {
        const local = localSeen(who.member);
        const synced = who.synced();
        if (local && (!synced || compareVersions(local, synced) > 0)) resend(local);
      }
      void hubFeed().then((f) => {
        if (f) autoWhatsNew(f);
      });
    },
  );
  onCleanup(stopWaiting);
  const open = () => shown();
  // First focus is the kit's own, Close (M-2): an Enter meant for something else never leaves the page.
  return (
    <Sheet
      open={!!open()}
      title="What's new"
      class="wnx-sheet"
      onClose={() => closeWhatsNew()}
      foot={
        <Show
          when={open()?.view && open()?.auto}
          fallback={
            <Btn kind="pri" class="wnx-ok" onClick={() => closeWhatsNew()}>
              Done
            </Btn>
          }
        >
          {/* Opening the page marks the update seen: the address changes, and the sheet closes with it (K18). */}
          <a class="u-btn pri wnx-go" href={changesPage(open()?.view?.version, updateFields(m.workspace()).available)} onClick={() => closeWhatsNew()}>
            <span>See all changes</span>
          </a>
        </Show>
      }
    >
      <Show when={open()} keyed>
        {(o) => <Body open={o} />}
      </Show>
    </Sheet>
  );
}
