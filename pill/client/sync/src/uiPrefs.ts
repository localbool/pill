// A member's own UI preferences, as the hub keeps them on his member row
// (`ui_prefs`, changed with `member.set_ui_prefs`) and every device of his
// reads them: Search's category order and folding, the sidebar's section
// order and folding, the models he starred, which Settled sections the
// sidebar hides (Search always finds them), and which of the sidebar's thread
// sections (Working, Waiting, Snoozed) it shows. Beside them, the shapes of
// `threads.search`, Search's opt-in look through what was said in threads.

import type { Row } from "./frames.js";

/** A category of Search's results. */
export type SearchCategory = "discussions" | "threads" | "tasks" | "outcomes";
/** A section of a project's sidebar. */
export type SidebarSection = "outcomes" | "discussions";

/** A model starred in the model picker: its harness and its model, kept apart (a model may hold `:` or `/`). */
export interface FavoriteModel {
  harness: string;
  model: string;
}

/** The most models a member may star (the hub refuses more). */
export const FAVORITE_MODELS_MAX = 100;

/** Search's categories when the member set no order. */
export const DEFAULT_SEARCH_ORDER: readonly SearchCategory[] = Object.freeze(["discussions", "threads", "tasks", "outcomes"] as SearchCategory[]);
/** The sidebar's sections when the member set no order: Outcomes on top. */
export const DEFAULT_SIDEBAR_ORDER: readonly SidebarSection[] = Object.freeze(["outcomes", "discussions"] as SidebarSection[]);

/** `ui_prefs` as the member row carries it: every field may be left out. */
export interface MemberUiPrefsWire {
  search_order?: SearchCategory[];
  search_collapsed?: Partial<Record<SearchCategory, boolean>>;
  sidebar_order?: SidebarSection[];
  sidebar_collapsed?: Partial<Record<SidebarSection, boolean>>;
  favorite_models?: FavoriteModel[];
  /** Only `true` is kept; left out is off. */
  hide_settled_outcomes?: boolean;
  hide_settled_threads?: boolean;
  hide_settled_discussions?: boolean;
  show_waiting_section?: boolean;
  hide_working_section?: boolean;
  hide_snoozed_threads?: boolean;
}

/** The preferences resolved: every order whole, every fold said, the starred models listed. */
export interface MemberUiPrefs {
  searchOrder: SearchCategory[];
  searchCollapsed: Record<SearchCategory, boolean>;
  sidebarOrder: SidebarSection[];
  sidebarCollapsed: Record<SidebarSection, boolean>;
  favoriteModels: FavoriteModel[];
  /** The sidebar hides a project's Settled outcomes (Search still finds them). */
  hideSettledOutcomes: boolean;
  /** The sidebar hides Home's Settled threads (Search still finds them). */
  hideSettledThreads: boolean;
  /** The sidebar hides a project's Settled discussions (Search still finds them). */
  hideSettledDiscussions: boolean;
  /** The sidebar folds threads waiting in the background (on a thread, a tool or a task) into Waiting. Off by default. */
  showWaitingSection: boolean;
  /** The sidebar leaves running threads in its main list, with no Working section. Off by default: Working shows. */
  hideWorkingSection: boolean;
  /** The sidebar hides its Snoozed section (Search still finds snoozed threads). */
  hideSnoozedThreads: boolean;
}

/**
 * What `member.set_ui_prefs` takes: a patch. A field left out stays as it was; folding merges by key (`false`
 * unfolds); an order names each entry once, the rest following in the default order; `favorite_models` is the whole
 * list (`[]` clears it); a switch (`hide_settled_*`, `show_waiting_section`, `hide_working_section`,
 * `hide_snoozed_threads`) is `true` or `false`.
 */
export interface MemberUiPrefsPatch {
  search_order?: SearchCategory[];
  search_collapsed?: Partial<Record<SearchCategory, boolean>>;
  sidebar_order?: SidebarSection[];
  sidebar_collapsed?: Partial<Record<SidebarSection, boolean>>;
  favorite_models?: FavoriteModel[];
  hide_settled_outcomes?: boolean;
  hide_settled_threads?: boolean;
  hide_settled_discussions?: boolean;
  show_waiting_section?: boolean;
  hide_working_section?: boolean;
  hide_snoozed_threads?: boolean;
}

/**
 * Every default: Search's and the sidebar's default order, nothing folded, nothing starred, no Settled section hidden,
 * Working and Snoozed shown, Waiting not.
 */
export const DEFAULT_MEMBER_UI_PREFS: Readonly<MemberUiPrefs> = Object.freeze({
  searchOrder: [...DEFAULT_SEARCH_ORDER],
  searchCollapsed: { discussions: false, threads: false, tasks: false, outcomes: false },
  sidebarOrder: [...DEFAULT_SIDEBAR_ORDER],
  sidebarCollapsed: { outcomes: false, discussions: false },
  favoriteModels: [],
  hideSettledOutcomes: false,
  hideSettledThreads: false,
  hideSettledDiscussions: false,
  showWaitingSection: false,
  hideWorkingSection: false,
  hideSnoozedThreads: false,
});

/** Which threads `threads.search` looks in: a project's discussions as the app lists them, or every other thread. */
export type ThreadSearchKind = "discussions" | "threads";

/** The arguments of `threads.search`. */
export interface ThreadsSearchArgs {
  /** The words to find (at most 500 characters). */
  query: string;
  /** Only this project's threads (Home left out). */
  project?: string | null;
  kind?: ThreadSearchKind | null;
  /** Hits per page: 20 when left out, at most 50. */
  limit?: number | null;
  /** The `next_cursor` of the page before. */
  cursor?: string | null;
}

/** One thing said that `threads.search` found. */
export interface ThreadSearchHit {
  thread_id: string;
  title: string;
  project: string | null;
  project_name: string | null;
  kind: ThreadSearchKind;
  seq: number;
  last_seq: number;
  at: number;
  /** The words found in context, each `[marked]`. */
  snippet: string;
  excerpt: string;
  speaker: string;
  /**
   * `message` (from a member, a contact, another thread or the system), `text` (the agent's words), `consult` (a
   * second opinion asked of a model), `peer_ask` or `peer_answer` (a question between threads and its answer).
   */
  message_kind: "message" | "text" | "consult" | "peer_ask" | "peer_answer" | (string & {});
}

/** What `threads.search` answers: hits newest first. */
export interface ThreadsSearchResult {
  query: string;
  hits: ThreadSearchHit[];
  has_more: boolean;
  next_cursor: string | null;
}

const SEARCH_CATEGORIES = new Set<string>(DEFAULT_SEARCH_ORDER);
const SIDEBAR_SECTIONS = new Set<string>(DEFAULT_SIDEBAR_ORDER);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An order as it is shown: what is known of `given`, each once, the rest of `canonical` after it. */
function orderOf<T extends string>(given: unknown, canonical: readonly T[], known: Set<string>): T[] {
  const out: T[] = [];
  if (Array.isArray(given)) for (const item of given) if (typeof item === "string" && known.has(item) && !out.includes(item as T)) out.push(item as T);
  for (const item of canonical) if (!out.includes(item)) out.push(item);
  return out;
}

function foldedOf<T extends string>(given: unknown, canonical: readonly T[]): Record<T, boolean> {
  const out = {} as Record<T, boolean>;
  for (const key of canonical) out[key] = isObject(given) && given[key] === true;
  return out;
}

function favoritesOf(given: unknown): FavoriteModel[] {
  const out: FavoriteModel[] = [];
  if (!Array.isArray(given)) return out;
  for (const fav of given) {
    if (!isObject(fav) || typeof fav.harness !== "string" || typeof fav.model !== "string") continue;
    const next = { harness: fav.harness, model: fav.model };
    if (!out.some((had) => favoriteModelKey(had) === favoriteModelKey(next))) out.push(next);
  }
  return out;
}

/**
 * The preferences resolved from a member row (its `ui_prefs`) or from `ui_prefs` itself: every default filled in,
 * anything unknown or repeated dropped.
 */
export function resolveMemberUiPrefs(memberOrPrefs?: Row | MemberUiPrefsWire | null): MemberUiPrefs {
  const source = memberOrPrefs as Record<string, unknown> | null | undefined;
  // A member row (it has an `id`, and `ui_prefs` when any is set), or the prefs themselves.
  const row = isObject(source) && ("ui_prefs" in source || "id" in source);
  const wire: Record<string, unknown> = row ? (isObject(source.ui_prefs) ? source.ui_prefs : {}) : isObject(source) ? source : {};
  return {
    searchOrder: orderOf(wire.search_order, DEFAULT_SEARCH_ORDER, SEARCH_CATEGORIES),
    searchCollapsed: foldedOf(wire.search_collapsed, DEFAULT_SEARCH_ORDER),
    sidebarOrder: orderOf(wire.sidebar_order, DEFAULT_SIDEBAR_ORDER, SIDEBAR_SECTIONS),
    sidebarCollapsed: foldedOf(wire.sidebar_collapsed, DEFAULT_SIDEBAR_ORDER),
    favoriteModels: favoritesOf(wire.favorite_models),
    hideSettledOutcomes: wire.hide_settled_outcomes === true,
    hideSettledThreads: wire.hide_settled_threads === true,
    hideSettledDiscussions: wire.hide_settled_discussions === true,
    showWaitingSection: wire.show_waiting_section === true,
    hideWorkingSection: wire.hide_working_section === true,
    hideSnoozedThreads: wire.hide_snoozed_threads === true,
  };
}

/**
 * `patch` applied to `current` as the hub applies a patch it takes, for drawing it at once before the hub confirms
 * it. An empty order is left out here (the hub refuses one); a screen rolls back any patch the hub refuses.
 */
export function mergeMemberUiPrefs(current: MemberUiPrefs, patch: MemberUiPrefsPatch): MemberUiPrefs {
  const searchCollapsed = { ...current.searchCollapsed };
  for (const [key, folded] of Object.entries(patch.search_collapsed ?? {})) if (SEARCH_CATEGORIES.has(key)) searchCollapsed[key as SearchCategory] = folded === true;
  const sidebarCollapsed = { ...current.sidebarCollapsed };
  for (const [key, folded] of Object.entries(patch.sidebar_collapsed ?? {})) if (SIDEBAR_SECTIONS.has(key)) sidebarCollapsed[key as SidebarSection] = folded === true;
  const trimmed = patch.favorite_models?.map((fav) => ({ harness: fav.harness.trim(), model: fav.model.trim() }));
  return {
    searchOrder: patch.search_order?.length ? orderOf(patch.search_order, DEFAULT_SEARCH_ORDER, SEARCH_CATEGORIES) : [...current.searchOrder],
    searchCollapsed,
    sidebarOrder: patch.sidebar_order?.length ? orderOf(patch.sidebar_order, DEFAULT_SIDEBAR_ORDER, SIDEBAR_SECTIONS) : [...current.sidebarOrder],
    sidebarCollapsed,
    favoriteModels: trimmed ? favoritesOf(trimmed) : current.favoriteModels.map((fav) => ({ ...fav })),
    hideSettledOutcomes: switchOf(patch.hide_settled_outcomes, current.hideSettledOutcomes),
    hideSettledThreads: switchOf(patch.hide_settled_threads, current.hideSettledThreads),
    hideSettledDiscussions: switchOf(patch.hide_settled_discussions, current.hideSettledDiscussions),
    showWaitingSection: switchOf(patch.show_waiting_section, current.showWaitingSection),
    hideWorkingSection: switchOf(patch.hide_working_section, current.hideWorkingSection),
    hideSnoozedThreads: switchOf(patch.hide_snoozed_threads, current.hideSnoozedThreads),
  };
}

/** A switch as a patch leaves it: a boolean given wins, anything else (left out) keeps what was. */
function switchOf(given: unknown, current: boolean): boolean {
  return typeof given === "boolean" ? given : current;
}

/** The longest harness and model a starred model holds, in characters (the hub refuses longer). */
const FAVORITE_HARNESS_MAX = 64;
const FAVORITE_MODEL_MAX = 200;
/** The switches, in the order the hub writes them (`MemberUiPrefs`'s fields). */
const SWITCHES = ["hide_settled_outcomes", "hide_settled_threads", "hide_settled_discussions", "show_waiting_section", "hide_working_section", "hide_snoozed_threads"] as const;
const REFUSED = Symbol("refused");
type Refused = typeof REFUSED;

/** A kept order as the hub reads it back: what it knows, each once; none left, none (`tolerant_order`). */
function heldOrder(given: unknown, known: Set<string>): string[] | undefined {
  if (!Array.isArray(given)) return undefined;
  const out: string[] = [];
  for (const item of given) if (typeof item === "string" && known.has(item) && !out.includes(item)) out.push(item);
  return out.length ? out : undefined;
}

/** Kept folds as the hub reads them back: known keys that are `true`, in the hub's key order; none, none (`tolerant_folded`). */
function heldFolds(given: unknown, canonical: readonly string[]): Record<string, true> | undefined {
  if (!isObject(given)) return undefined;
  const out: Record<string, true> = {};
  for (const key of canonical) if (given[key] === true) out[key] = true;
  return Object.keys(out).length ? out : undefined;
}

/**
 * A member row's `ui_prefs` as the hub reads it back (`MemberUiPrefs`): what this build knows, what a later release
 * added dropped, every field in the order the hub writes them. `null` when the row holds none.
 */
function heldPrefs(held: unknown): Record<string, unknown> | null {
  if (!isObject(held)) return null;
  const favs = Array.isArray(held.favorite_models)
    ? held.favorite_models.filter((f): f is { harness: string; model: string } => isObject(f) && typeof f.harness === "string" && typeof f.model === "string").map((f) => ({ harness: f.harness, model: f.model }))
    : undefined;
  return canonical({
    search_order: heldOrder(held.search_order, SEARCH_CATEGORIES),
    search_collapsed: heldFolds(held.search_collapsed, DEFAULT_SEARCH_ORDER),
    sidebar_order: heldOrder(held.sidebar_order, SIDEBAR_SECTIONS),
    sidebar_collapsed: heldFolds(held.sidebar_collapsed, DEFAULT_SIDEBAR_ORDER),
    favorite_models: favs,
    hide_settled_outcomes: held.hide_settled_outcomes === true || undefined,
    hide_settled_threads: held.hide_settled_threads === true || undefined,
    hide_settled_discussions: held.hide_settled_discussions === true || undefined,
    show_waiting_section: held.show_waiting_section === true || undefined,
    hide_working_section: held.hide_working_section === true || undefined,
    hide_snoozed_threads: held.hide_snoozed_threads === true || undefined,
  });
}

/** The fields the hub writes, in its order, each left out when unset (`false` switches too). */
const FIELDS = ["search_order", "search_collapsed", "sidebar_order", "sidebar_collapsed", "favorite_models", ...SWITCHES] as const;
function canonical(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of FIELDS) if (fields[key] !== undefined) out[key] = fields[key];
  return out;
}

/** A given order as the hub keeps it: each once, known, the rest of `canonical` after it; refused when empty, repeated or unknown. */
function keptOrder(given: unknown, canonicalOrder: readonly string[], known: Set<string>): string[] | Refused {
  if (!Array.isArray(given) || given.length === 0) return REFUSED;
  const out: string[] = [];
  for (const item of given) {
    if (typeof item !== "string" || !known.has(item) || out.includes(item)) return REFUSED;
    out.push(item);
  }
  for (const item of canonicalOrder) if (!out.includes(item)) out.push(item);
  return out;
}

/** Folds as the hub keeps them: `patch` merged over what is kept, every `false` dropped; refused on an unknown key or a non-boolean. */
function keptFolds(held: unknown, patch: unknown, canonicalOrder: readonly string[], known: Set<string>): Record<string, true> | undefined | Refused {
  if (!isObject(patch)) return REFUSED;
  const merged: Record<string, boolean> = { ...(heldFolds(held, canonicalOrder) ?? {}) };
  for (const [key, folded] of Object.entries(patch)) {
    if (!known.has(key) || typeof folded !== "boolean") return REFUSED;
    merged[key] = folded;
  }
  return heldFolds(merged, canonicalOrder);
}

/** A starred model's name as the hub keeps it: trimmed, never empty, too long nor holding a control character. */
function keptName(given: unknown, most: number): string | Refused {
  if (typeof given !== "string") return REFUSED;
  const text = given.trim();
  // `char::is_control`: the C0 and C1 controls and DEL.
  if (!text || [...text].length > most || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return REFUSED;
  return text;
}

/** What `applyMemberUiPrefsPatch` says the hub does with a patch. */
export type KeptUiPrefs = { refused: true } | { refused: false; prefs: MemberUiPrefsWire | null };

/**
 * `patch` (what `member.set_ui_prefs` takes) applied to `held` (a member row's `ui_prefs`) as the hub's `apply_patch`
 * applies it, for the patches the app sends: the `ui_prefs` it keeps after it (`prefs`, `null` when none is left), or
 * `refused` where the hub refuses the patch. What a screen draws a change with before the hub answers
 * (`PREDICT["member.set_ui_prefs"]`); the row the hub sends has the last word. Not a byte-for-byte twin of serde's
 * reading: JS `trim()` and Rust `str::trim` part on a few characters (U+0085, U+FEFF), and serde also reads a struct
 * given as an array. Neither is anything the app sends.
 */
export function applyMemberUiPrefsPatch(held: unknown, patch: unknown): KeptUiPrefs {
  const kept = applied(held, patch);
  return kept === REFUSED ? { refused: true } : { refused: false, prefs: kept };
}

/** `ui_prefs` as the hub reads a member row's back: `null` when it holds none. Exported for the predictor's no-op check. */
export function heldMemberUiPrefs(held: unknown): MemberUiPrefsWire | null {
  return heldPrefs(held) as MemberUiPrefsWire | null;
}

function applied(held: unknown, patch: unknown): MemberUiPrefsWire | null | Refused {
  if (!isObject(patch)) return REFUSED;
  const out: Record<string, unknown> = heldPrefs(held) ?? {};
  // `null` is left out, as serde reads an `Option` field.
  const given = (key: string) => patch[key] !== undefined && patch[key] !== null;
  if (given("search_order")) {
    const order = keptOrder(patch.search_order, DEFAULT_SEARCH_ORDER, SEARCH_CATEGORIES);
    if (order === REFUSED) return REFUSED;
    out.search_order = order;
  }
  if (given("search_collapsed")) {
    const folds = keptFolds(out.search_collapsed, patch.search_collapsed, DEFAULT_SEARCH_ORDER, SEARCH_CATEGORIES);
    if (folds === REFUSED) return REFUSED;
    out.search_collapsed = folds;
  }
  if (given("sidebar_order")) {
    const order = keptOrder(patch.sidebar_order, DEFAULT_SIDEBAR_ORDER, SIDEBAR_SECTIONS);
    if (order === REFUSED) return REFUSED;
    out.sidebar_order = order;
  }
  if (given("sidebar_collapsed")) {
    const folds = keptFolds(out.sidebar_collapsed, patch.sidebar_collapsed, DEFAULT_SIDEBAR_ORDER, SIDEBAR_SECTIONS);
    if (folds === REFUSED) return REFUSED;
    out.sidebar_collapsed = folds;
  }
  if (given("favorite_models")) {
    const list = patch.favorite_models;
    if (!Array.isArray(list) || list.length > FAVORITE_MODELS_MAX) return REFUSED;
    const kept: FavoriteModel[] = [];
    for (const fav of list) {
      if (!isObject(fav)) return REFUSED;
      const harness = keptName(fav.harness, FAVORITE_HARNESS_MAX);
      if (harness === REFUSED) return REFUSED;
      const model = keptName(fav.model, FAVORITE_MODEL_MAX);
      if (model === REFUSED) return REFUSED;
      const next = { harness, model };
      if (!kept.some((had) => favoriteModelKey(had) === favoriteModelKey(next))) kept.push(next);
    }
    out.favorite_models = kept;
  }
  for (const key of SWITCHES) {
    if (!given(key)) continue;
    if (typeof patch[key] !== "boolean") return REFUSED;
    // Only `true` is kept: off is left out.
    out[key] = patch[key] === true ? true : undefined;
  }
  const kept = canonical(out);
  return Object.keys(kept).length ? (kept as MemberUiPrefsWire) : null;
}

/** One key for a starred model: its harness and model, kept apart by a character neither holds. */
export function favoriteModelKey(fav: FavoriteModel): string {
  return `${fav.harness}\u0001${fav.model}`;
}

/** Whether the member starred this harness's model. */
export function isFavoriteModel(prefs: MemberUiPrefs, harness: string, model: string): boolean {
  const key = favoriteModelKey({ harness, model });
  return prefs.favoriteModels.some((fav) => favoriteModelKey(fav) === key);
}

/**
 * The starred models with `fav` starred (at the end) or unstarred: the whole list `favorite_models` takes. A blank
 * harness or model is never starred, nor one past `FAVORITE_MODELS_MAX`: the list comes back as it was.
 */
export function toggleFavoriteModel(prefs: MemberUiPrefs, fav: FavoriteModel): FavoriteModel[] {
  const wanted = { harness: fav.harness.trim(), model: fav.model.trim() };
  const key = favoriteModelKey(wanted);
  const kept = prefs.favoriteModels.filter((had) => favoriteModelKey(had) !== key).map((had) => ({ ...had }));
  if (kept.length < prefs.favoriteModels.length) return kept;
  if (!wanted.harness || !wanted.model || kept.length >= FAVORITE_MODELS_MAX) return kept;
  return [...kept, wanted];
}
