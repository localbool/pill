// The ⌘K palette's commands (Wave N10): things to do, not places to go. The palette lists them under "Actions": on an
// empty open the contextual ones first (the thread shown now: pin it, move it, its Deliverable panel), then the rest
// the member runs most (frecency, `frecency.ts`), then the built-in order; with words, those whose name or keywords
// match, best first.
//
// A command is a plain record. Its `run` is handed the context it was offered in and the app's effects (`PaletteEffects`,
// supplied by Search.tsx), so this file reads no page and a test runs it as is. Other screens add their own with
// `registerPaletteCommand` (one fixed command) or `registerPaletteCommandProvider` (a list made from the context each
// time the palette draws, read reactively where the provider reads signals): the Review queue (Wave N11) is the first.

import type { Row } from "@pill/sync";
import { isStuck, isWaiting, runsNow, snoozedUntil } from "../shell/grouping";
import { hubCheckIn, listedThread } from "../thread/messageable";
import type { ListedRoles } from "../thread/messageable";
import "../i18n/catalogs/en/search";
import { localeNow } from "../i18n/current";
import { t, tIn } from "../i18n/t";
import type { Key } from "../i18n/types";

/** The thread shown now, as the palette reads it. */
export interface PaletteThread {
  id: string;
  title: string;
  project: string | null;
  pinned: boolean;
  /** It can be moved to another place: a thread of its own, not an Assistant contact's chat. */
  movable: boolean;
}

/** What the palette knows as it draws: where the member is, and what the built-in commands need to say and do. */
export interface PaletteContext {
  /** The place shown: a project's id, or null for Home. */
  project: string | null;
  /**
   * The place shown, by name (a project's, or "Home"): what a command bound to this place says it acts on, under a
   * scope pick that may read All projects. Absent or empty: the token says no place.
   */
  placeName?: string | null;
  /** The screen shown, by its kind (`thread`, `needs`, `deliverable`, …). */
  screen: string;
  /** Home's own Inbox is shown (`#/inbox/home`), never every place's: what runs over an Inbox runs over that one. */
  homeInbox?: boolean;
  /** The thread shown, or null on any other screen. */
  thread: PaletteThread | null;
  /** The theme chosen, and the mode shown (Dark or Light) when it follows the device. */
  theme: "dark" | "light" | "system";
  shown: "dark" | "light";
  /** The member's waiting Asks, in the Inbox's order (Blocking first): how many, and the first. */
  asks: { count: number; first: { id: string; project: string | null } | null };
  /** The Deliverable panel: open beside the thread shown, or a Deliverable's own screen shown. */
  deliverable: { beside: boolean; screen: boolean };
  /**
   * Threads in this place that nothing holds, as the device's copy reads them once caught up: a preview of what "Settle
   * idle threads" settles (its count, and whether an empty open offers it). The hub decides what it settles.
   */
  idle: readonly string[];
  /** ⌘ (an Apple device) or Ctrl for a shortcut. */
  apple: boolean;
  /**
   * New thread's shortcut reaches the app: the desktop app, the iPad app or an installed PWA. A browser tab keeps ⌘N /
   * Ctrl+N for a window of its own (`shell/newShortcut.ts`), so there the palette shows no key caps it cannot keep.
   */
  newShortcutWorks: boolean;
  /** Back and Forward go somewhere from here (`route.ts` `canGoBack`, `canGoForwardHistory`). */
  canBack?: boolean;
  canForward?: boolean;
  /** An entry can be added to the vault from here (`feat:composer_superpowers`, with the composer's own `/vault`), by the owner. */
  vaultAdd?: boolean;
}

/** What a command does to the app: Search.tsx's, a test's stand-ins. */
export interface PaletteEffects {
  setTheme(t: "dark" | "light" | "system"): void;
  pin(thread: string, on: boolean): void;
  /** Opens "Move thread to…" inside the palette. */
  moveThread(): void;
  /** Opens an Ask (`ask` null: the Inbox) in a place. */
  openAsk(project: string | null, ask: string | null): void;
  openDeliverablePanel(thread: string): void;
  closeDeliverablePanel(thread: string): void;
  /** Leaves a Deliverable's own screen (Back). */
  leaveDeliverable(): void;
  /**
   * Settles every idle thread of the place (`project`, null for Home) through the hub (`threads.settle_idle`), which
   * decides which; never one of `exclude` (the thread shown now; Search adds those with a draft).
   */
  settleIdle(project: string | null, exclude: readonly string[]): void;
  newDiscussion(project: string | null): void;
  openSettings(project: string | null): void;
  /** The app's one Back and its Forward, as their keys run them. */
  back(): void;
  forward(): void;
  /** Opens the vault's Add over the screen shown; saved, it goes into the composer the palette was opened from, if any. */
  addToVault(): void;
  toast(text: string): void;
}

/** When a command is offered: on an empty open, for words typed, or both (the default). */
export type PaletteOffer = "empty" | "query" | "both";

export interface PaletteCommand {
  /** Unique: a registered command stands in for a built-in or earlier one with its id, until it is taken away. */
  id: string;
  /** Its name, as a row says it: a short imperative, never a sentence. */
  title: string;
  /** Its name in English, where `title` is in another language: words find it by either. */
  english?: string | undefined;
  /** More words it is found by (`theme` finds "Switch theme to Dark"). */
  keywords?: readonly string[];
  /** An icon of the app's sprite (`i-pin`), drawn before the name. */
  icon?: string;
  /** A compact token at the row's end (`3 waiting`, `Current`). */
  meta?: string;
  /** Key caps of a shortcut that really runs it (`["⌘", "N"]`): never one that does not. */
  shortcut?: readonly string[];
  /** About the screen shown now: listed first on an empty open. */
  contextual?: boolean;
  /**
   * How far up an empty open lists it among the commands that are not contextual (default 0): a higher one comes before
   * every lower one, whatever the member runs most; frecency orders those of one priority.
   */
  priority?: number;
  /**
   * It changes many things at once (Settle idle threads): words find it only when one of them is one of its keywords,
   * whole (`settle`, `idle`, `tidy`, never `se` or `settl`), and it is listed after every other command they find, so
   * Enter on the start of a word never runs it in place of a safe one (`sett` is Open Settings). Its keywords are only
   * the words that ask for it: a word of its name that also finds other things (`threads`) is left out, and does not.
   */
  bulk?: boolean;
  offer?: PaletteOffer;
  /** The palette stays open after it runs (a sub-mode of its own). */
  keepOpen?: boolean;
  /** Offered only where this says so (default: always). */
  when?: (ctx: PaletteContext) => boolean;
  run: (ctx: PaletteContext, fx: PaletteEffects) => void;
}

/** A list of commands made from the context each time the palette draws. */
export type PaletteCommandProvider = (ctx: PaletteContext) => readonly PaletteCommand[];

// Each model on the page adds its own (the app's, the Menu Bar's beside it): under one id the latest one still there is
// offered, so one that goes leaves the one under it. An id with none left is not kept.
type Stacks<T> = Map<string, Array<{ value: T }>>;
const registered: Stacks<PaletteCommand> = new Map();
const providers: Stacks<PaletteCommandProvider> = new Map();
const listeners = new Set<() => void>();
const changed = () => {
  for (const f of listeners) f();
};

/** Puts `value` on top of those under `id`. Gives what takes it, and it alone, away again: once, in any order. */
function stack<T>(stacks: Stacks<T>, id: string, value: T): () => void {
  const entry = { value };
  const under = stacks.get(id);
  if (under) under.push(entry);
  else stacks.set(id, [entry]);
  changed();
  return () => {
    // Looked up anew: after a reset, what is under this id is not this one's.
    const now = stacks.get(id);
    const at = now ? now.indexOf(entry) : -1;
    if (!now || at < 0) return;
    now.splice(at, 1);
    if (!now.length) stacks.delete(id);
    changed();
  };
}
/** The one offered under each id: the latest still there. */
const tops = <T>(stacks: Stacks<T>): T[] => [...stacks.values()].map((s) => s[s.length - 1]!.value);

/**
 * Adds a command to the palette, in place of one with its id already there. Says how to take it away again: the one
 * added before it under that id, if still there, is then offered again.
 */
export function registerPaletteCommand(cmd: PaletteCommand): () => void {
  return stack(registered, cmd.id, cmd);
}

/**
 * Adds a provider of commands under `id`, in place of one with that id already there: called with the context each time
 * the palette draws, its commands offered beside the built-in ones. A provider that throws offers nothing. Says how to
 * take it away again: the one added before it under that id, if still there, is then asked again.
 */
export function registerPaletteCommandProvider(id: string, provider: PaletteCommandProvider): () => void {
  return stack(providers, id, provider);
}

/** Calls `f` whenever a command or provider is added or taken away; says how to stop. */
export function onPaletteRegistryChange(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** The key caps of New thread's shortcut (`shell/newShortcut.ts`): ⌘N on an Apple device, Ctrl+N elsewhere. */
export const newShortcut = (apple: boolean): readonly string[] => (apple ? ["⌘", "N"] : ["Ctrl", "N"]);

/** The key caps of Back and Forward (`shell/navKeys.ts`): ⌘[ and ⌘] on an Apple device, Alt with an arrow elsewhere. */
export const historyShortcut = (way: "back" | "forward", apple: boolean): readonly string[] => (apple ? ["⌘", way === "back" ? "[" : "]"] : ["Alt", way === "back" ? "←" : "→"]);

/** How many waiting Asks, as a token. */
export const waitingWord = (n: number): string => (n > 0 ? t("search.meta.waiting", { n: String(n) }) : t("search.meta.inboxClear"));
/** How many idle threads, as a token. */
export const idleWord = (n: number): string => (n > 0 ? t("search.meta.idle", { n: String(n) }) : t("search.meta.noneIdle"));
/**
 * How many idle threads in the place a settle acts on, as a token (`2 in Cobalt`): the place named, since the scope pick
 * beside it may read All projects while Settle idle threads only ever settles the place shown. No name: `idleWord`.
 */
export const idleInWord = (n: number, place: string | null | undefined): string => {
  const name = place?.trim();
  return n > 0 && name ? t("search.meta.idleIn", { n: String(n), place: name }) : idleWord(n);
};

/** What a built-in command is called, and the words it is found by. */
type Said = Extract<Key, `search.cmd.${string}` | "common.newDiscussion" | "common.newThread">;
const named = (key: Said): Pick<PaletteCommand, "title" | "english"> => ({ title: t(key), english: localeNow() === "en" ? undefined : tIn("en", key) });
/** A built-in command, its words read as they are asked for: they follow the app's language. English ones find it in any. */
const said = (title: Said, words: Said, rest: Omit<PaletteCommand, "title" | "english" | "keywords">): PaletteCommand => ({
  ...rest,
  get title() {
    return named(title).title;
  },
  get english() {
    return named(title).english;
  },
  get keywords() {
    return (localeNow() === "en" ? t(words) : `${tIn("en", words)} ${t(words)}`).split(" ");
  },
});

/** The built-in commands, in their default order. */
export const BUILT_IN: readonly PaletteCommand[] = [
  said("search.cmd.pin", "search.cmd.pin.words", {
    id: "thread.pin",
    icon: "i-pin",
    contextual: true,
    when: (c) => !!c.thread,
    run: (c, fx) => c.thread && fx.pin(c.thread.id, !c.thread.pinned),
  }),
  said("search.cmd.move", "search.cmd.move.words", {
    id: "thread.move",
    icon: "i-forward",
    contextual: true,
    keepOpen: true,
    when: (c) => !!c.thread?.movable,
    run: (_c, fx) => fx.moveThread(),
  }),
  said("search.cmd.panelOpen", "search.cmd.panel.words", {
    id: "deliverable.panel",
    icon: "i-beside",
    contextual: true,
    when: (c) => !!c.thread || c.deliverable.screen,
    run: (c, fx) => {
      if (c.deliverable.screen) return fx.leaveDeliverable();
      if (!c.thread) return;
      if (c.deliverable.beside) fx.closeDeliverablePanel(c.thread.id);
      else fx.openDeliverablePanel(c.thread.id);
    },
  }),
  said("search.cmd.nextAsk", "search.cmd.nextAsk.words", {
    id: "asks.next",
    // Its words are never "inbox": typing it opens Go to's Inbox, as it always has.
    icon: "i-ask",
    run: (c, fx) => fx.openAsk(c.asks.first?.project ?? c.project, c.asks.first?.id ?? null),
  }),
  said("common.newDiscussion", "search.cmd.new.words", {
    id: "new",
    icon: "i-compose",
    run: (c, fx) => fx.newDiscussion(c.project),
  }),
  said("search.cmd.vaultAdd", "search.cmd.vaultAdd.words", {
    id: "vault.add",
    icon: "i-lock",
    when: (c) => c.vaultAdd === true,
    run: (_c, fx) => fx.addToVault(),
  }),
  said("search.cmd.settleIdle", "search.cmd.settleIdle.words", {
    id: "threads.settle-idle",
    // Bulk: its words are never "threads", "clean" or "archive", which look for a thread or name another thing done to one.
    icon: "i-check",
    bulk: true,
    // Always the hub's call: it settles what is idle there, never what a copy behind it thinks is.
    run: (c, fx) => fx.settleIdle(c.project, c.thread ? [c.thread.id] : []),
  }),
  said("search.cmd.toLight", "search.cmd.themeToggle.words", {
    id: "theme.toggle",
    icon: "i-theme",
    offer: "empty",
    run: (c, fx) => fx.setTheme(c.shown === "dark" ? "light" : "dark"),
  }),
  ...(
    [
      ["dark", "search.cmd.themeDark", "search.cmd.themeDark.words"],
      ["light", "search.cmd.themeLight", "search.cmd.themeLight.words"],
      ["system", "search.cmd.themeSystem", "search.cmd.themeSystem.words"],
    ] as const
  ).map(([theme, title, words]) =>
    said(title, words, {
      id: `theme.${theme}`,
      icon: "i-theme",
      offer: "query",
      run: (_c, fx) => fx.setTheme(theme),
    }),
  ),
  said("search.cmd.settings", "search.cmd.settings.words", {
    id: "settings",
    icon: "i-gear",
    run: (c, fx) => fx.openSettings(c.project),
  }),
  // Found by their names, never on an empty open: with no Back drawn beside the sidebar, the way back from a jump.
  said("search.cmd.back", "search.cmd.back.words", {
    id: "nav.back",
    icon: "i-back",
    offer: "query",
    when: (c) => c.canBack === true,
    run: (_c, fx) => fx.back(),
  }),
  said("search.cmd.forward", "search.cmd.forward.words", {
    id: "nav.forward",
    icon: "i-forward",
    offer: "query",
    when: (c) => c.canForward === true,
    run: (_c, fx) => fx.forward(),
  }),
];

/**
 * A command as the context draws it: its words (Pin or Unpin, Open or Close, Discussion or Thread, Light or Dark), its
 * token (`Current`, `3 waiting`) and its shortcut.
 */
export function describe(cmd: PaletteCommand, ctx: PaletteContext): PaletteCommand {
  switch (cmd.id) {
    case "thread.pin":
      return ctx.thread?.pinned ? { ...cmd, ...named("search.cmd.unpin") } : cmd;
    case "deliverable.panel":
      return ctx.deliverable.screen || ctx.deliverable.beside ? { ...cmd, ...named("search.cmd.panelClose") } : cmd;
    case "asks.next":
      return { ...cmd, meta: waitingWord(ctx.asks.count) };
    case "new":
      return { ...cmd, ...named(ctx.project ? "common.newDiscussion" : "common.newThread"), ...(ctx.newShortcutWorks ? { shortcut: newShortcut(ctx.apple) } : {}) };
    case "threads.settle-idle":
      // A count only for what the copy sees idle: none seen is no promise the hub has none. The place is named: the
      // scope pick above may read All projects, yet only the place shown is settled.
      return ctx.idle.length ? { ...cmd, meta: idleInWord(ctx.idle.length, ctx.placeName) } : cmd;
    case "nav.back":
    case "nav.forward":
      return { ...cmd, shortcut: historyShortcut(cmd.id === "nav.back" ? "back" : "forward", ctx.apple) };
    case "theme.toggle":
      return { ...cmd, ...named(ctx.shown === "dark" ? "search.cmd.toLight" : "search.cmd.toDark") };
    case "theme.dark":
    case "theme.light":
    case "theme.system":
      return ctx.theme === cmd.id.slice("theme.".length) ? { ...cmd, meta: t("search.meta.current") } : cmd;
    default:
      return cmd;
  }
}

/**
 * Every command offered in `ctx`, each once (a registered command over a built-in of its id, a provider's over both),
 * those whose `when` refuses it left out, each drawn for the context (`describe`).
 */
export function paletteCommands(ctx: PaletteContext, builtIn: readonly PaletteCommand[] = BUILT_IN): PaletteCommand[] {
  const byId = new Map<string, PaletteCommand>();
  for (const c of builtIn) byId.set(c.id, c);
  for (const c of tops(registered)) byId.set(c.id, c);
  for (const p of tops(providers)) {
    let made: readonly PaletteCommand[] = [];
    try {
      made = p(ctx) ?? [];
    } catch {
      made = [];
    }
    for (const c of made) if (c && typeof c.id === "string" && typeof c.title === "string" && typeof c.run === "function") byId.set(c.id, c);
  }
  const out: PaletteCommand[] = [];
  for (const c of byId.values()) {
    let offered = true;
    try {
      offered = !c.when || c.when(ctx);
    } catch {
      offered = false;
    }
    if (offered) out.push(describe(c, ctx));
  }
  return out;
}

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * How well `query` finds a command: 0 for not at all. Each word typed must start a word of its name or keywords, or
 * failing that be held in the name; a word starting the name's words counts most, then a keyword's start, then a part
 * of the name. The whole query starting the name counts more again. A command with an English name beside its own counts
 * by the one that finds it best.
 */
export function scoreCommand(cmd: Pick<PaletteCommand, "title" | "english" | "keywords">, query: string): number {
  const own = scoreNamed(cmd.title, cmd.keywords ?? [], query);
  return cmd.english ? Math.max(own, scoreNamed(cmd.english, cmd.keywords ?? [], query)) : own;
}

function scoreNamed(name: string, keywords: readonly string[], query: string): number {
  const q = words(query);
  if (!q.length) return 0;
  const title = name.toLowerCase();
  const tw = words(name);
  const kw = keywords.flatMap((k) => words(k));
  let score = 0;
  for (const w of q) {
    if (tw.some((t) => t.startsWith(w))) score += 3;
    else if (kw.some((k) => k.startsWith(w))) score += 2;
    else if (title.includes(w)) score += 1;
    else return 0;
  }
  if (title.startsWith(query.trim().toLowerCase())) score += 2;
  return score;
}

/** Whether a word typed is the whole of one of the command's keywords: what a bulk command needs to be found. */
function askedFor(cmd: Pick<PaletteCommand, "keywords">, query: string): boolean {
  const said = new Set((cmd.keywords ?? []).flatMap((k) => words(k)));
  return words(query).some((w) => said.has(w));
}

/**
 * The commands words find, best first, the default order breaking a tie; those offered only on an empty open left out.
 * A bulk command is found only by one of its keywords typed whole, and comes after every other found, whatever its score.
 */
export function matchCommands(cmds: readonly PaletteCommand[], query: string, limit = 6): PaletteCommand[] {
  return cmds
    .map((c, i) => ({ c, i, s: c.offer === "empty" || (c.bulk && !askedFor(c, query)) ? 0 : scoreCommand(c, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => Number(!!a.c.bulk) - Number(!!b.c.bulk) || b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.c);
}

/**
 * How many Actions an empty open lists. Eight: the thread's own three, a provider's contextual one (asks waiting), Jump
 * to next waiting Ask, New discussion and Settle idle threads (threads seen idle) still leave room for the theme toggle;
 * the empty palette stays inside the window on Desktop, Tablet and Phone (n10-palette-shots.mjs measures it).
 */
export const EMPTY_ACTIONS_LIMIT = 8;

/**
 * The Actions of an empty open: the contextual ones first (in their order), then the rest by their `priority` (highest
 * first), the member's most run among those of one priority (`scores`, each command's frecency by id), then the default
 * order; those offered only for words left out. Settle idle threads is left out while none are seen idle, so an empty
 * open never offers what would do nothing (words still find it, and the hub settles what is idle there).
 */
export function emptyActions(cmds: readonly PaletteCommand[], ctx: PaletteContext, scores: ReadonlyMap<string, number>, limit = EMPTY_ACTIONS_LIMIT): PaletteCommand[] {
  const offered = cmds.filter((c) => c.offer !== "query" && !(c.id === "threads.settle-idle" && ctx.idle.length === 0));
  const context = offered.filter((c) => c.contextual);
  const rest = offered
    .map((c, i) => ({ c, i }))
    .filter((x) => !x.c.contextual)
    .sort((a, b) => (b.c.priority ?? 0) - (a.c.priority ?? 0) || (scores.get(b.c.id) ?? 0) - (scores.get(a.c.id) ?? 0) || a.i - b.i)
    .map((x) => x.c);
  return [...context, ...rest].slice(0, limit);
}

/** What `idleThreads` reads beside each thread's picked fields. */
export interface IdleFacts {
  /** The place: a project's id, or null for Home. */
  project: string | null;
  /** The thread shown now: never settled from under the member. */
  current: string | null;
  /** The Hive roles and the workspace's (`listedThread`): undefined while still read, when nothing is settled. */
  roles: ListedRoles | undefined;
  /** Threads with an open Ask of any kind (the member's, one for Hive, one held). */
  asked: ReadonlySet<string>;
  /** Threads holding an open item's live claim: at work on a task, whatever their row says. */
  claimed?: ReadonlySet<string>;
  /** Threads a queued or running job's end wakes (`jobWaiters`), and those a pending wake is set for. */
  jobThreads?: ReadonlySet<string>;
  wakeThreads?: ReadonlySet<string>;
  drafted: (id: string) => boolean;
  at: number;
}

/**
 * The threads "Settle idle threads" settles, from Search's picks (`SEARCH_THREAD_FIELDS`): only what the sidebar lists
 * in this place (`listedThread`: never a helper, a routine's run, a hidden check-in, an Assistant contact's chat, an
 * agent's discussion the member never joined or another role's task), at rest as the hub's own auto-settle reads it
 * (`warm` or `asleep`, never settled, parked, queued or any state the app has no word for), not snoozed, not claiming
 * an item, not
 * pinned, no turn running or queued, not judged stuck, waiting on nothing in the background (its own work, helpers, a
 * job's end, a wake), no open Ask and no draft in it, and never the thread shown now. Nothing while the roles are read.
 */
export function idleThreads(keys: readonly string[], picked: Readonly<Record<string, Row>>, o: IdleFacts): string[] {
  if (!o.roles) return [];
  const roles = o.roles;
  return keys.filter((id) => {
    const t = picked[id];
    if (!t || id === o.current) return false;
    if ((typeof t.project === "string" && t.project ? t.project : null) !== o.project) return false;
    // At rest, by an allow-list (`auto_settle.rs`): a state this app does not know yet is never taken for idle.
    if ((t.state !== "warm" && t.state !== "asleep") || snoozedUntil(t, o.at) !== null) return false;
    if (o.claimed?.has(id)) return false;
    if (t.pinned === true || runsNow(t) || isStuck(t) || isWaiting(t, id, o.jobThreads, o.wakeThreads)) return false;
    if (Array.isArray(t.queued) && t.queued.length > 0) return false;
    if (hubCheckIn(t["origin.hidden"]) || !!t["assistant.contact_id"] || !listedThread(t, roles, id)) return false;
    return !o.asked.has(id) && !o.drafted(id);
  });
}

/** Resets the registry (a test's fresh start). */
export function resetPaletteRegistry(): void {
  registered.clear();
  providers.clear();
  changed();
}
