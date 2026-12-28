// What's New, worked out with no page: the hub's feed (`GET /whats-new.json`) made into the one view the modal draws
// (versions, and a release's notes: `releaseNotes.ts`). However many releases a person skipped, they read as one update: one headline, at most four
// highlights up top, and the rest folded by section, each item once.

import "../i18n/catalogs/en/panels";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import { compareVersions, normalizeVersion, parseVersion } from "./releaseNotes";

export * from "./releaseNotes";

export interface WhatsNewItem {
  id: string;
  title: string;
  description: string;
}

export interface WhatsNewSection {
  id: string;
  title: string;
  items: WhatsNewItem[];
}

export interface WhatsNewRelease {
  version: string;
  released_at: string;
  title: string;
  summary: string;
  highlights: WhatsNewItem[];
  sections: WhatsNewSection[];
}

export type ReleaseChannel = "stable" | "redpill";

export interface WhatsNewFeedResponse {
  schema: 1;
  channel: ReleaseChannel;
  current_version: string;
  /** Newest first. */
  releases: WhatsNewRelease[];
}

/** A section as the modal draws it: its items, each once, and how many. */
export interface ComposedSection {
  id: string;
  title: string;
  items: WhatsNewItem[];
  count: number;
}

/** The one view of an update, however many releases it spans. */
export interface WhatsNewView {
  channel: ReleaseChannel;
  /** The version now running, normalized. */
  version: string;
  /** The version the person last saw, normalized, when the view spans a jump. */
  fromVersion: string | null;
  /** How many releases it spans. */
  releaseCount: number;
  /** The newest spanned release's day, as the feed says it. */
  releasedAt: string;
  title: string;
  summary: string;
  /** At most `HIGHLIGHTS_MOST`, newest first. */
  highlights: WhatsNewItem[];
  sections: ComposedSection[];
  /** Opened by hand: the releases before the newest, each as it was published. */
  earlierReleases: WhatsNewRelease[];
}

export type WhatsNewOutcome =
  /** A first start on this member (nothing seen, not updated from anything): marked seen, never shown. */
  | { kind: "seed_silent"; markVersion: string }
  | { kind: "none" }
  | { kind: "empty"; channel: ReleaseChannel }
  | { kind: "show"; view: WhatsNewView };

/** The most highlights shown up top; the rest fold into "More highlights". */
export const HIGHLIGHTS_MOST = 4;
/** The most releases listed under "Earlier updates". */
export const EARLIER_MOST = 10;
/**
 * The folded highlights' section id: never a slug (`pill-release whats-new validate` keeps section ids to lowercase
 * letters, digits, `-` and `_`, starting with a letter or digit), so a changelog section of any id keeps its items.
 */
export const MORE_HIGHLIGHTS_ID = ":more-highlights";

// ------------------------------------------------------------------ the feed

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function readItem(raw: unknown): WhatsNewItem | null {
  const r = raw as Partial<WhatsNewItem> | null;
  if (!r || typeof r !== "object") return null;
  const id = text(r.id);
  const title = text(r.title);
  return id && title ? { id, title, description: text(r.description) } : null;
}
const readItems = (raw: unknown): WhatsNewItem[] => (Array.isArray(raw) ? raw.map(readItem).filter((i): i is WhatsNewItem => !!i) : []);

/**
 * A feed as the hub serves it, or a bundled one (`whats-new-<channel>.json`, which names no current version): what
 * the modal can use of it, or null when it is not one. Releases that name no version are left out; the rest are put
 * newest first, whatever order the file kept them in.
 */
export function readFeed(raw: unknown): WhatsNewFeedResponse | null {
  const f = raw as Record<string, unknown> | null;
  if (!f || typeof f !== "object" || f.schema !== 1 || !Array.isArray(f.releases)) return null;
  const channel: ReleaseChannel = f.channel === "redpill" ? "redpill" : "stable";
  const releases: WhatsNewRelease[] = [];
  for (const r of f.releases as unknown[]) {
    const o = r as Record<string, unknown> | null;
    if (!o || typeof o !== "object") continue;
    const version = normalizeVersion(text(o.version));
    if (!version) continue;
    const sections = Array.isArray(o.sections)
      ? (o.sections as unknown[])
          .map((s) => {
            const so = s as Record<string, unknown> | null;
            const id = text(so?.id);
            return id ? { id, title: text(so?.title) || id, items: readItems(so?.items) } : null;
          })
          .filter((s): s is WhatsNewSection => !!s)
      : [];
    releases.push({ version, released_at: text(o.released_at), title: text(o.title), summary: text(o.summary), highlights: readItems(o.highlights), sections });
  }
  releases.sort((a, b) => compareVersions(b.version, a.version));
  return { schema: 1, channel, current_version: text(f.current_version), releases };
}

/** How long the hub's feed is waited for: a slow hub never holds the Settings button. */
export const FEED_MS = 5_000;

/** What a promise gives, or null when it rejects, throws as it is asked for, or takes longer than `ms`. */
async function within(ask: () => Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), ms);
    });
    return await Promise.race([ask(), late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The hub's feed, read the way the page reaches the hub: `GET /whats-new.json` at its address, or, through a
 * pill.link relay (no address, `base` null), the line's `release.whats_new` read, which answers the same JSON. Either
 * way it is read by `readFeed`, and anything else (a hub from before the feed or the read, a line down, too slow, an
 * answer that is no feed) is null: the caller falls back to the app's own notes.
 */
export async function liveFeed(base: string | null, ways: { http: (at: URL) => Promise<unknown>; relay: () => Promise<unknown> }, ms = FEED_MS): Promise<WhatsNewFeedResponse | null> {
  const raw = base ? await within(() => ways.http(new URL("/whats-new.json", base)), ms) : await within(ways.relay, ms);
  return readFeed(raw);
}

// ------------------------------------------------------------------ one view

/**
 * Releases newest first, as one view. Each item is said once across the whole view, in the newest release's words: an
 * item that was a highlight in any of them is a highlight (at most four up top, the rest under "More highlights"),
 * and any other item sits in the section its newest release put it in. Sections keep the order they first appear in,
 * newest first, with the newest release's title; one left with nothing is dropped.
 */
function synthesize(channel: ReleaseChannel, spanned: WhatsNewRelease[], version: string, fromVersion: string | null): WhatsNewView {
  const newest = spanned[0]!;
  // Each item's newest words, and where its newest release put it.
  const words = new Map<string, WhatsNewItem>();
  const home = new Map<string, string>();
  const highlighted = new Set<string>();
  const highlightOrder: string[] = [];
  const sectionOrder: string[] = [];
  const titles = new Map<string, string>();
  for (const r of spanned) {
    for (const h of r.highlights) {
      if (!words.has(h.id)) words.set(h.id, h);
      if (!highlighted.has(h.id)) {
        highlighted.add(h.id);
        highlightOrder.push(h.id);
      }
    }
    for (const sec of r.sections) {
      if (!titles.has(sec.id)) {
        titles.set(sec.id, sec.title);
        sectionOrder.push(sec.id);
      }
      for (const item of sec.items) {
        if (!words.has(item.id)) words.set(item.id, item);
        if (!home.has(item.id)) home.set(item.id, sec.id);
      }
    }
  }
  const allHighlights = highlightOrder.map((id) => words.get(id)!);
  const highlights = allHighlights.slice(0, HIGHLIGHTS_MOST);
  const overflow = allHighlights.slice(HIGHLIGHTS_MOST);
  const placed = new Map<string, WhatsNewItem[]>(sectionOrder.map((id) => [id, []]));
  const done = new Set<string>();
  for (const r of spanned)
    for (const sec of r.sections)
      for (const item of sec.items) {
        if (highlighted.has(item.id) || done.has(item.id) || home.get(item.id) !== sec.id) continue;
        done.add(item.id);
        placed.get(sec.id)!.push(words.get(item.id)!);
      }
  const sections: ComposedSection[] = [];
  if (overflow.length) sections.push({ id: MORE_HIGHLIGHTS_ID, title: t("panels.whatsNew.moreHighlights"), items: overflow, count: overflow.length });
  for (const id of sectionOrder) {
    const items = placed.get(id)!;
    if (items.length) sections.push({ id, title: titles.get(id)!, items, count: items.length });
  }
  return {
    channel,
    version,
    fromVersion: spanned.length > 1 ? fromVersion : null,
    releaseCount: spanned.length,
    releasedAt: newest.released_at,
    title: newest.title,
    summary: newest.summary,
    highlights,
    sections,
    earlierReleases: [],
  };
}

/** A Redpill build: a pre-release named `redpill` (`0.1.0-redpill.6`). */
export const isRedpillVersion = (version: string | null | undefined): boolean => {
  const v = parseVersion(version);
  return !!v && v.pre[0]?.toLowerCase() === "redpill";
};

/**
 * Whether a feed is for another track than the one running: a Redpill build reading Stable's notes, or a release
 * reading a feed of Redpill builds alone (the track was switched and the update to it has not come yet). A dev build
 * (`0.1.0`) reading a feed that is not all Redpill builds is not one.
 */
export function otherTrack(feed: WhatsNewFeedResponse, current: string): boolean {
  if (feed.channel === "stable") return isRedpillVersion(current);
  return !isRedpillVersion(current) && feed.releases.length > 0 && feed.releases.every((r) => isRedpillVersion(r.version));
}

export interface ComposeOptions {
  /** The newest version this member dismissed (synced, or this device's own mark, whichever is newer). */
  lastSeen?: string | null;
  /** The version this page ran before an update reloaded it (`pill:updated-from`): the baseline when nothing was seen. */
  updatedFrom?: string | null;
  /** The version now running; else the feed's `current_version`. Nothing newer is ever shown. */
  currentVersion?: string | null;
  mode: "auto" | "manual";
}

/**
 * What to do with a feed. `auto`, on load: a first start is marked seen silently; otherwise every release since what
 * was seen (or, with nothing seen, since the version the page updated from), up to what runs now, as one view, or
 * nothing; never a feed of another track. `manual`, from Settings: the newest release that runs (or ran), with up to
 * ten before it under "Earlier updates"; a release found and not installed is never one of them.
 */
export function composeWhatsNew(feed: WhatsNewFeedResponse, opts: ComposeOptions): WhatsNewOutcome {
  const current = normalizeVersion(opts.currentVersion || feed.current_version);
  const releases = current ? feed.releases.filter((r) => compareVersions(r.version, current) <= 0) : [...feed.releases];
  if (opts.mode === "manual") {
    const newest = releases[0];
    if (!newest) return { kind: "empty", channel: feed.channel };
    const view = synthesize(feed.channel, [newest], newest.version, null);
    view.earlierReleases = releases.slice(1, 1 + EARLIER_MOST);
    return { kind: "show", view };
  }
  if (!current || otherTrack(feed, current)) return { kind: "none" };
  const lastSeen = normalizeVersion(opts.lastSeen);
  const updatedFrom = normalizeVersion(opts.updatedFrom);
  if (!lastSeen && !updatedFrom) return { kind: "seed_silent", markVersion: current };
  // What was seen wins over the version reloaded from: a release missed in between is still shown.
  const baseline = (lastSeen ?? updatedFrom)!;
  const spanned = releases.filter((r) => compareVersions(r.version, baseline) > 0);
  if (!spanned.length) return { kind: "none" };
  return { kind: "show", view: synthesize(feed.channel, spanned, current, baseline) };
}

// ------------------------------------------------------------------ words

/** `v1.6.0`, `v0.1.0-redpill.6`. */
export const vLabel = (version: string): string => `v${normalizeVersion(version) ?? version}`;

/** A feed's day (`2026-12-09`, or an ISO time) in the reader's words, or "" when it is not one: as the app's language writes it, English as the device does. */
export function dayLabel(releasedAt: string, locale: string | undefined = localeNow() === "en" ? undefined : localeNow()): string {
  if (!releasedAt) return "";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(releasedAt) ? new Date(`${releasedAt}T12:00:00Z`) : new Date(releasedAt);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(d);
}

/** The line under the headline: the jump it spans, else the day it was released. */
export function subtitle(view: WhatsNewView, locale?: string): string {
  if (view.fromVersion && view.releaseCount > 1) return t("panels.whatsNew.updatedFrom", { from: vLabel(view.fromVersion), to: vLabel(view.version) });
  return dayLabel(view.releasedAt, locale);
}

/** This device's own mark of what the member dismissed, before the synced row carries it. */
export const seenKey = (member: string): string => `pill:whats-new-seen:${member}`;
