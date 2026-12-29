// The app's language as the app holds it (wiki architecture/i18n-chinese-localization): the member's choice, synced by
// their hub as `ui_prefs.locale`, and the language it comes to on this device. System is each device's own, so a phone
// and a Mac may differ.
//
// It speaks anything but English only where the hub says `feat:i18n_chinese`. That is remembered (`ENABLED_KEY`), as the
// choice is (`SYNCED_KEY`), so the next start speaks it from its first frame (`public/boot-guard.js`), and one with
// neither kept is as it always was. A screen not paired yet has no welcome: its hub says it in `/pill.json`, and the
// sign-in and pairing screens speak the device's language by that alone, with nothing kept (`offerUnpaired`).
//
// A switch loads nothing again and never shows two languages: the page stays whole in the old one until the new one's
// words are in, then changes in one flush (`draw`).

import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { isUiLocale } from "@pill/sync/uiPrefs";
import { stillFrame } from "../appearance/apply";
import { LAZY_LOCALES, catalogIn, loadCatalog } from "./catalogs";
import { localeReadBy } from "./current";
import { deviceLanguages, htmlLangFor, resolveLocale } from "./detect";
import type { LocalePref, SupportedLocale } from "./types";

/** This device's copy of the member's choice, for the next start. None: System. */
export const SYNCED_KEY = "pill.locale.synced";
/** Kept while the hub this device is on is known to offer the app's languages. */
export const ENABLED_KEY = "pill.locale.enabled";

/** The member's choice as their hub keeps it. `offered` and `pref` are read in an effect: signals, followed. */
export interface LocaleSync {
  /** Whether this hub offers the app's languages; null before it has said. */
  offered(): boolean | null;
  /** What it keeps, null for System; undefined only before the member's record is here. */
  pref(): SupportedLocale | null | undefined;
  /** Sends a choice, null for System. Refused, it throws or rejects. */
  save(pref: SupportedLocale | null): unknown;
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
/** Null takes the key away. A storage that refuses holds for this page only. */
const keep = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
  } catch {
    /* for this page only */
  }
};
const named = (v: unknown): SupportedLocale | null => (isUiLocale(v) ? v : null);

let enabled = read(ENABLED_KEY) !== null;
/** Whether the hub this screen is signing in to offers them, as `/pill.json` said it: until its welcome does, and never kept. */
let unpaired = false;
/** What the hub last said the member chose; null is System. */
let held: SupportedLocale | null = named(read(SYNCED_KEY));
/** A choice being made here, until its hub has answered; `pref` null is System. */
let choosing: { pref: SupportedLocale | null } | null = null;
/** How often one was made or let go of: an older one has nothing more to say. */
let choices = 0;
let sync: LocaleSync | null = null;
/** The language the page is drawn in, read back at once: a signal shows a new value only once Solid flushes. */
let speaking: SupportedLocale = "en";

const [pref, setPref] = createSignal<LocalePref>(held ?? "auto", { ownedWrite: true });
const [active, setActive] = createSignal<SupportedLocale>("en", { ownedWrite: true });
const [busy, setBusy] = createSignal(false, { ownedWrite: true });
const [missing, setMissing] = createSignal(false, { ownedWrite: true });

/** What the member chose: `auto` is System. */
export const localePref = pref;
/** The language the app speaks now. */
export const activeLocale = active;
/** Whether a language's words are on their way, the page still whole in the one before. */
export const switching = busy;
/** Whether the page is not in the language chosen because its words did not come: choosing it again asks for them again. */
export const wordsMissing = missing;
localeReadBy(active);

const chosen = (): SupportedLocale | null => (choosing ? choosing.pref : held);
/** No choice counts before a hub is joined: it is the device's own language there. */
const comesTo = (choice: SupportedLocale | null): SupportedLocale => (enabled || unpaired ? resolveLocale(enabled ? choice : null, deviceLanguages()) : "en");

/** The nearest box round `el` that scrolls. */
function scrollerOf(el: Element): Element | null {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
}

/**
 * Draws the page in `locale`, in one step: what the page says it is in, the words, the title and every size they come to,
 * with no fade. `anchor` (the row it was chosen on) keeps its place on screen and the keyboard.
 */
function draw(locale: SupportedLocale, anchor?: Element | null): void {
  const root = typeof document === "undefined" ? null : document.documentElement;
  const lang = htmlLangFor(locale);
  if (locale === speaking && (!root || root.getAttribute("lang") === lang)) return;
  const at = anchor?.isConnected ? anchor : null;
  const top = at?.getBoundingClientRect().top ?? 0;
  const focused = at?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  stillFrame();
  speaking = locale;
  root?.setAttribute("lang", lang);
  setActive(locale);
  flush();
  if (!at?.isConnected) return;
  const moved = at.getBoundingClientRect().top - top;
  const scroller = moved ? scrollerOf(at) : null;
  if (scroller) scroller.scrollTop += moved;
  if (focused && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

let turn = 0;
/** The switch on its way, or the last one: `localeSettled` waits on it. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Speaks `locale` once its words are in; one asked for since goes first. Rejects where they did not come, the page left
 * as it was. Never draws within the caller's own turn, so an effect may ask.
 */
function speak(locale: SupportedLocale, anchor?: Element | null): Promise<void> {
  const mine = ++turn;
  if (!catalogIn(locale)) setBusy(true);
  const on = loadCatalog(locale).then(
    () => void (mine === turn && (setBusy(false), setMissing(false), draw(locale, anchor))),
    (e: unknown) => {
      if (mine === turn) (setBusy(false), setMissing(true));
      throw e;
    },
  );
  last = on.catch(() => {});
  return on;
}

/** Follows what is held now: the choice, whether it is offered, the device's own language. */
function follow(): void {
  const choice = chosen();
  setPref(choice ?? "auto");
  keep(SYNCED_KEY, choice);
  // A language whose words did not come is asked for again at the next change or start: the page is whole meanwhile.
  speak(comesTo(choice)).catch((e: unknown) => console.warn("The app's language did not load", e));
}

/** Fetches the Chinese words ahead, so a choice is instant: as a pointer, a finger or the keyboard comes to the row. */
export function preloadLocales(): void {
  for (const locale of LAZY_LOCALES) loadCatalog(locale).catch(() => {});
}

export interface Choosing {
  /** The row it is chosen on: it keeps its place and the keyboard. */
  anchor?: Element | null;
  /** Told once the page is drawn in another language, before the hub has answered. */
  onSpoken?: (locale: SupportedLocale) => void;
}

/**
 * Changes the member's language: its words first, then the page, then their hub. True once it holds. False, and all as it
 * was, where its words did not come (nothing is sent then) or the hub refused it. Let go of where a newer choice was made
 * meanwhile, which is then the one that answers.
 */
export async function setLocalePref(next: LocalePref, opts: Choosing = {}): Promise<boolean> {
  if (!sync || !enabled) return false;
  const adapter = sync;
  const mine = named(next);
  const n = ++choices;
  const to = comesTo(mine);
  // Before anything of it is said: a choice whose words do not come was never made.
  if (!catalogIn(to)) {
    setBusy(true);
    try {
      await loadCatalog(to);
    } catch {
      return n !== choices;
    } finally {
      if (n === choices) setBusy(false);
    }
    if (n !== choices) return true;
  }
  const before = held;
  const was = speaking;
  choosing = { pref: mine };
  setPref(mine ?? "auto");
  keep(SYNCED_KEY, mine);
  await speak(to, opts.anchor);
  if (n !== choices) return true;
  if (speaking !== was) opts.onSpoken?.(speaking);
  try {
    await adapter.save(mine);
    if (n !== choices) return true;
    held = mine;
    choosing = null;
    return true;
  } catch {
    if (n !== choices) return true;
    choosing = null;
    // The record drew the choice ahead of the answer: it takes it back itself, but maybe not yet.
    if (held === mine) held = before;
    setPref(held ?? "auto");
    keep(SYNCED_KEY, held);
    await speak(comesTo(held), opts.anchor).catch(() => {});
    return false;
  }
}

/** Joins the language to the member's hub. Returns the way out, which leaves what the hub last said. */
export function connectLocale(adapter: LocaleSync): () => void {
  sync = adapter;
  const stop = createRoot((dispose) => {
    createEffect(
      () => [adapter.offered(), adapter.pref()] as const,
      ([offered, said]) => {
        // Not said yet: what this device last knew stays, so a reload never flashes English.
        if (offered === null) return;
        enabled = offered;
        // The welcome has the last word: what `/pill.json` said is over.
        unpaired = false;
        keep(ENABLED_KEY, offered ? "1" : null);
        if (offered && said !== undefined) held = said;
        follow();
      },
    );
    return dispose;
  });
  return () => {
    stop();
    if (sync === adapter) sync = null;
    choices++;
    choosing = null;
  };
}

/**
 * What the hub this screen asks to sign in to says of the app's languages in `/pill.json`, there being no welcome yet: the
 * device's own language where it offers them, else English. For the sign-in and pairing screens alone, so nothing is kept
 * for the next start, and an app that has a hub already (it may be pairing with another) goes on as it is.
 */
export function offerUnpaired(offered: boolean): void {
  if (sync || unpaired === offered) return;
  unpaired = offered;
  follow();
}

/** A choice not answered yet is let go of: it was for the hub this screen was on, never for the next. */
export function dropLocaleChoice(): void {
  choices++;
  if (!choosing) return;
  choosing = null;
  follow();
}

/** A sign-out: the member's language is not the next one's. English, as a page that never heard of another, until a hub says more. */
export function forgetLocale(): void {
  choices++;
  choosing = null;
  held = null;
  enabled = unpaired = false;
  setPref("auto");
  keep(SYNCED_KEY, null);
  keep(ENABLED_KEY, null);
  void speak("en");
}

/** The longest a start waits for a language's words before it goes on in English. */
const START_WAIT_MS = 4000;

/** Settles once the page is in the language last asked for, or its words did not come, or in `START_WAIT_MS`. */
export function localeSettled(): Promise<unknown> {
  if (!busy() && speaking === comesTo(chosen())) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([last, new Promise((r) => (timer = setTimeout(r, START_WAIT_MS)))]).finally(() => {
    clearTimeout(timer);
    // The boot guard said the language ahead of its words. Without them the page is English, and says so.
    const root = typeof document === "undefined" ? null : document.documentElement;
    if (root && root.getAttribute("lang") !== htmlLangFor(speaking)) root.setAttribute("lang", htmlLangFor(speaking));
  });
}

let started = false;
/** Takes up the language this device last spoke. Once, as the app starts, before it draws. */
export function startLocale(): void {
  if (started) return;
  started = true;
  if (enabled) follow();
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  // System follows the device: another language chosen there is this page's at once.
  window.addEventListener("languagechange", () => void ((enabled ? chosen() === null : unpaired) && follow()));
}
