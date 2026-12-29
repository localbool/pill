// What the rest of the app asks of Settings without drawing it: the hub's settings record (`useSettings`), and the
// ways in by address (`openSettings`, `openSystem`). No page here: the sidebar, the composer and the start of the app
// import this, so the pages (`Settings.tsx`) are fetched only when they are opened. Never import one from here.

import { createEffect, createMemo, createRoot, createSignal, runWithOwner, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { SETTINGS_AREAS as ROUTE_AREAS, go, settingsAt, settingsOfTab } from "../route";
import type { SettingsArea as RouteArea } from "../route";
import { copyWhole, link, status, the } from "../sync";
import { str } from "../ui";
import { legacyItem, tabOf } from "./tabs";
import { onDictationSetup } from "../dictation/VoiceButton";

// ------------------------------------------------------------ the record's list

/** The record as it stands, asked for by none of its readers: null until it is in. */
const [listed, setListed] = createSignal<Row[] | null>(null, { ownedWrite: true });
export { listed };
let asking = false;
/** The next ask after one that failed, waiting out its backoff: dropped when a line opens and it is asked at once. */
let again: ReturnType<typeof setTimeout> | undefined;
let watching = false;

/** Who else reads the record as it comes (`onSettingsRecord`), and the last one, for a reader that starts after it. */
const readers = new Set<(rows: Row[]) => void>();
let lastRead: Row[] | null = null;
/** `read` with the record each time the hub answers it, and at once with one already in. */
export function onSettingsRecord(read: (rows: Row[]) => void): void {
  readers.add(read);
  if (lastRead) read(lastRead);
}

/**
 * Asks the hub for the list until it answers: while the line is down the ask fails at once and is asked again after a
 * backoff, or at once when a line opens (`watchLine`), so a cold load never idles on the timer once the line is up.
 */
function ask(wait = 500): void {
  if (listed() || asking) return;
  clearTimeout(again);
  again = undefined;
  let p: ReturnType<typeof the>;
  try {
    p = the();
  } catch {
    again = setTimeout(() => ask(Math.min(wait * 2, 10_000)), wait);
    return;
  }
  asking = true;
  // A line that opened while this was out: asked again at once on it, never after the timer.
  const on = untrack(link);
  p.settings().then(
    (r) => {
      asking = false;
      setListed(() => r.settings);
      lastRead = r.settings;
      for (const read of readers) read(r.settings);
    },
    () => {
      asking = false;
      if (untrack(link) !== on) ask(wait);
      else again = setTimeout(() => ask(Math.min(wait * 2, 10_000)), wait);
    },
  );
}

/**
 * Whether the copy holds the hub's core rows (Resources among them), so an empty list of them is empty: it holds them all
 * (`copyWhole`) and a catch-up came past its first part (`core`). Once so it stays so for as long as it holds them:
 * through a drop and the catch-up after it, whose phase is `core` again, and through a line cut while the tasks were on
 * their way (`whole` is false then, with no hub to come back to). Not when they were let go to be sent again, until the
 * catch-up is past that part anew. Watched for the session from `watchLine`, whatever page is open.
 */
let coreRows: Accessor<boolean> = () => false;
export const coreIn = (): boolean => coreRows();
const PAST_CORE: ReadonlySet<string | undefined> = new Set(["first", "history", "ready"]);

/** From the first use, once a session: every line that opens asks at once for a list still not read. */
function watchLine(): void {
  if (watching) return;
  watching = true;
  runWithOwner(null, () =>
    createRoot(() => {
      createEffect(link, () => ask());
      coreRows = createMemo((was?: boolean) => {
        const s = status();
        return copyWhole(s) && (!!was || PAST_CORE.has(s?.sync?.phase));
      });
    }),
  );
}

/** The record's settings, asked of the hub once a session. */
export function useSettings(): Accessor<Row[] | null> {
  watchLine();
  ask();
  return listed;
}

// ------------------------------------------------------------ the ways in

/** The router's word for an area, from a word the shell was given. */
export const routeArea = (area: string): RouteArea | undefined => ((ROUTE_AREAS as readonly string[]).includes(area) ? (area as RouteArea) : undefined);

/** Opens a Settings address: `openSettings("general", ["snooze"])`; no area is `#/settings`. */
export function openSettings(area = "", path: string[] = [], opts?: { replace?: boolean; taken?: () => void }): void {
  const a = routeArea(area);
  go(a ? settingsAt(a, ...path) : settingsAt(), opts);
}

/**
 * The address a tab of the retired window leads to (7.12, Ways in), with an account's own page where one is named:
 * a sign-in's account opens its page under Models (`#/settings/models/provider/<account>`). Kept by this name for the
 * screens that still ask for a tab (the composer, Usage, Getting started, the update notice): none opens a window.
 */
export function openSystem(part?: string, account: string | null = null, _straight = false, _title?: string): void {
  // Asked for no tab (the phone's More, "Settings"): the place itself, the list of areas on the phone.
  if (!part) return go(settingsAt());
  const tab = tabOf(part);
  if (account && (tab === "Harnesses" || part === "Accounts")) return go(settingsAt("models", "provider", account));
  // A project's Git account or connection (`git:<id>`, `con:<id>`, ProjectParts.tsx): its own page under Integrations.
  const item = legacyItem(account);
  if (item) return go(settingsAt("integrations", ...item.slice(1)));
  go(settingsOfTab(part));
}

// A mic tapped before dictation is set: Voice's page "Transcription". Said here, not by the pages, so the first tap after
// the app opens has somewhere to go.
onDictationSetup(() => go(settingsAt("voice", "transcription")));
