// A project's wiki, the parts that need no page: how fresh a page is (the
// record's own rule, `pill_proto::wiki`), the words for each state and each
// Hive Review cadence, what a slug may be, how pages sit in folders, and a
// refusal said without the record's names in it.

import type { Freshness } from "./freshness";
import { agoSaid } from "../hive/agoSaid";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";
import { joinList } from "../i18n/join";

export { AGING_AFTER, STALE_AFTER, freshness, wantsLook } from "./freshness";
export type { Dated, Freshness } from "./freshness";

/**
 * One name of a slug (`pill_proto::wiki::wiki_slug_ok`): lowercase letters, digits, dashes and dots, starting and
 * ending with a letter or a digit, never two dots together (`relay-protocol`, `pill.link`, `v1.2`).
 */
const NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
/** The longest a slug may be, its folders included (`pill_proto::wiki::WIKI_SLUG_MOST`). */
export const SLUG_MOST = 160;
/** The most parts a slug may have, its page included (`WIKI_SLUG_DEPTH_MOST`): `pill.link/spec/relay` is three. */
export const SLUG_DEPTH = 6;
/** A folder's overview page: `pill.link/spec/index` (`pill_proto::wiki::WIKI_FOLDER_INDEX`). */
export const FOLDER_INDEX = "index";
/** A wiki page's slug: a name, or folders and a name joined by `/`, at most six parts and 160 characters. */
export const SLUG = {
  test: (slug: string): boolean =>
    slug.length <= SLUG_MOST && slug.split("/").length <= SLUG_DEPTH && slug.split("/").every((n) => NAME.test(n) && !n.includes("..")),
};
/** One name of a slug made before dots were allowed (`wiki_legacy_name_ok`): a trailing dash allowed (`notes-`). */
const LEGACY_NAME = /^[a-z0-9][a-z0-9-]*$/;
/**
 * A slug that may name a page that is there (`pill_proto::wiki::wiki_slug_known`): one `SLUG` takes, or one made
 * under the old rule, whose names may end in a dash. A link names a page by this; a new page is still made by `SLUG`.
 */
export const SLUG_KNOWN = {
  test: (slug: string): boolean =>
    slug.length <= SLUG_MOST && slug.split("/").length <= SLUG_DEPTH && slug.split("/").every((n) => (NAME.test(n) && !n.includes("..")) || LEGACY_NAME.test(n)),
};
/** The project's fixed page of rules: pinned, never archived or unpinned. */
export const RULES = "rules";
/** The folder that holds the project's playbooks. */
export const PLAYBOOKS = "playbooks";
/** Whether a page is the project's fixed Rules page. */
export const isRules = (slug: unknown): boolean => slug === RULES;
/**
 * Whether a folder stays where it is (no Move folder): the wiki's top, the Playbooks folder, and the Rules page's own
 * slug, as the record fixes only that page (`wiki_is_rules`); a folder under it (`rules/<sub>`) moves like any other.
 * `project`: in a project's wiki; a contact's has no Playbooks and no fixed Rules, so only its top stays.
 */
export const folderStays = (path: string, project = true): boolean => !path || (project && (path === PLAYBOOKS || isRules(path)));
/** The longest a page's summary may be: it is one line of the index. */
export const SUMMARY_MOST = 120;
/** The longest a title may be. */
export const TITLE_MOST = 120;

export const FRESHNESS_WORDS: Readonly<Record<Freshness, string>> = {
  get fresh() { return t("wiki.fresh.fresh"); },
  get aging() { return t("wiki.fresh.aging"); },
  get stale() { return t("wiki.fresh.stale"); },
  get needs_review() { return t("wiki.fresh.review"); },
};

/** Hive Review's cadences, in the order the picker lists them, each with its words. */
export const CADENCES = (): ReadonlyArray<readonly [key: string, words: string]> => [
  ["off", t("wiki.w.off")],
  ["every_15m", t("wiki.every.m15")],
  ["every_1h", t("wiki.every.h1")],
  ["every_6h", t("wiki.every.h6")],
  ["every_day", t("wiki.every.day")],
  ["every_week", t("wiki.every.week")],
];

const cadenceLists = new Map<string, ReadonlyArray<{ value: string; name: string }>>();
/** The cadences as a select's options, one list for each language: never a new one while a choice is on its way. */
export function cadenceOptions(): ReadonlyArray<{ value: string; name: string }> {
  const locale = localeNow();
  let list = cadenceLists.get(locale);
  if (!list) cadenceLists.set(locale, (list = CADENCES().map(([value, name]) => ({ value, name }))));
  return list;
}

/** A cadence as the record keeps it: one it does not know, or none, is off. */
export function cadenceOf(v: unknown): string {
  return typeof v === "string" && CADENCES().some(([k]) => k === v) ? v : "off";
}

export function cadenceWords(v: unknown): string {
  const k = cadenceOf(v);
  return CADENCES().find(([key]) => key === k)![1];
}

/** A slug from a title, while the slug has not been typed: `Testing and offbox` is `testing-and-offbox`. */
export function slugFrom(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+/, "")
    .slice(0, 64)
    .replace(/[-.]+$/, "");
}

/** What is wrong with a slug, in words; empty when it is fine. `folder`: the folder it is made in, said apart. */
export function slugProblem(slug: string, folder = ""): string {
  const full = folder ? `${folder}/${slug}` : slug;
  if (!slug) return t("wiki.slug.need");
  if (SLUG.test(full)) return "";
  if (full.length > SLUG_MOST) return t("wiki.slug.most", { n: SLUG_MOST - (folder ? folder.length + 1 : 0) });
  if (full.split("/").length > SLUG_DEPTH) return t("wiki.slug.deep", { n: SLUG_DEPTH - 1 });
  return t("wiki.slug.shape");
}

/**
 * A folder's name as a person reads it: `playbooks` is `Playbooks`, `release-notes` is `Release notes`. A name with a
 * dot in it (`app.example`, `v1.2`) is a name as written, a site's or a version's, and stays as it is.
 */
export function folderName(name: string): string {
  if (name.includes(".")) return name;
  const words = name.replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A page of the topic list: what the tree needs of it. */
export interface Topic {
  slug?: unknown;
  title?: unknown;
  pinned?: unknown;
}

/** A folder of the topic list: its path (`playbooks/release`), its name, the folders in it and its pages. */
export interface Folder<P extends Topic> {
  path: string;
  name: string;
  folders: Folder<P>[];
  pages: P[];
}

/** The topic list, in the order it is drawn: the Rules page, then the folders (Playbooks first), then the pages at the top. */
export interface Tree<P extends Topic> {
  rules: P | null;
  folders: Folder<P>[];
  pages: P[];
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
/** Pinned first, then by title. */
const byPin = (a: Topic, b: Topic) => Number(!!b.pinned) - Number(!!a.pinned) || text(a.title).localeCompare(text(b.title));

/**
 * The pages grouped by folder, as `pill_proto::wiki::wiki_folder` places them: `playbooks/release/hotfix` sits in
 * Release, in Playbooks. `playbooks`: the Playbooks folder is there even with no page in it, and first. `rules`: the
 * Rules page stands apart, first (a project's wiki); a contact's wiki has neither, its `rules` an ordinary page.
 */
export function topicTree<P extends Topic>(pages: readonly P[], playbooks = true, rules = true): Tree<P> {
  const top: Folder<P> = { path: "", name: "", folders: [], pages: [] };
  const folderAt = (path: string): Folder<P> => {
    let at = top;
    for (const name of path.split("/")) {
      const p = at.path ? `${at.path}/${name}` : name;
      let next = at.folders.find((f) => f.path === p);
      if (!next) at.folders.push((next = { path: p, name: folderName(name), folders: [], pages: [] }));
      at = next;
    }
    return at;
  };
  if (playbooks) folderAt(PLAYBOOKS);
  let fixed: P | null = null;
  for (const p of pages) {
    const slug = text(p.slug);
    if (rules && isRules(slug)) {
      fixed = p;
      continue;
    }
    const cut = slug.lastIndexOf("/");
    (cut > 0 ? folderAt(slug.slice(0, cut)) : top).pages.push(p);
  }
  const order = (f: Folder<P>) => {
    f.pages.sort(byPin);
    f.folders.sort((a, b) => (playbooks ? Number(b.path === PLAYBOOKS) - Number(a.path === PLAYBOOKS) : 0) || a.name.localeCompare(b.name));
    f.folders.forEach(order);
  };
  order(top);
  return { rules: fixed, folders: top.folders, pages: top.pages };
}

/**
 * The pages of a tree, one after another as they are drawn (UNIFIED_SPEC 7.9, "List order"; A19 point 14): the pages at
 * the top of the wiki first, Rules first; then each sub-wiki, Playbooks first, and inside one its sub-wikis before its
 * pages. A sub-wiki's overview page (`<sub-wiki>/index`) is no row of any list.
 */
export function treeOrder<P extends Topic>(t: Tree<P>): P[] {
  const out: P[] = t.rules ? [t.rules] : [];
  out.push(...t.pages);
  const walk = (f: Folder<P>) => {
    f.folders.forEach(walk);
    out.push(...listedPages(f));
  };
  t.folders.forEach(walk);
  return out;
}

/** Whether a page is a sub-wiki's overview (`runbooks/index`): shown on the sub-wiki's own screen, never as a row. */
export const isOverview = (slug: unknown): boolean => typeof slug === "string" && slug.includes("/") && slug.slice(slug.lastIndexOf("/") + 1) === FOLDER_INDEX;

/** A sub-wiki's pages as its rows list them: its overview page left out. */
export const listedPages = <P extends Topic>(f: Folder<P>): P[] => f.pages.filter((p) => !isOverview(p.slug));

/** The folders a slug sits in, outermost first: `playbooks/release/hotfix` is in `playbooks` and `playbooks/release`. */
export function foldersOf(slug: string): string[] {
  const names = slug.split("/").slice(0, -1);
  return names.map((_, i) => names.slice(0, i + 1).join("/"));
}

/** A page's body without a first heading that only says its title again: the page's own header already does. */
export function withoutTitle(body: string, title: string): string {
  // One pass over the first line, with no regular expression that could backtrack over a long run of `#` or spaces:
  // leading white space, `#`, at least one space or tab, then the words, less a closing run of `#` and the spaces
  // round it.
  let i = 0;
  while (i < body.length && /\s/.test(body[i]!)) i++;
  if (body[i] !== "#") return body;
  i++;
  const gap = i;
  while (body[i] === " " || body[i] === "\t") i++;
  if (i === gap) return body;
  let end = body.indexOf("\n", i);
  const next = end < 0 ? body.length : end + 1;
  if (end < 0) end = body.length;
  if (end > i && body[end - 1] === "\r") end--;
  let stop = end;
  while (stop > i && (body[stop - 1] === " " || body[stop - 1] === "\t")) stop--;
  let hashes = stop;
  while (hashes > i && body[hashes - 1] === "#") hashes--;
  // A heading of `#` alone keeps one as its words, as the record reads it.
  if (hashes > i) stop = hashes;
  else if (stop > i) stop = i + 1;
  while (stop > i && (body[stop - 1] === " " || body[stop - 1] === "\t")) stop--;
  if (stop <= i || body.slice(i, stop).trim().toLowerCase() !== title.trim().toLowerCase()) return body;
  // Blank lines straight after the title go with it.
  let j = next;
  let k = j;
  while (k < body.length && (body[k] === " " || body[k] === "\t" || body[k] === "\r" || body[k] === "\n")) {
    if (body[k] === "\n") j = k + 1;
    k++;
  }
  return body.slice(j);
}

/** When, as a person says it: `just now`, `9 min ago`, `2 d ago`. `ago` is the boards' short form. */
export function when(short: string): string {
  return agoSaid(short);
}

/** A page matches the words in its title, summary, slug or body; every word must be found. */
export function matches(p: { title?: unknown; summary?: unknown; slug?: unknown; body?: unknown }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [p.title, p.summary, p.slug, p.body].map((v) => (typeof v === "string" ? v : "")).join("\n").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * A refusal in words a person reads. The record's reasons can name its commands, fields and ids (`wiki.write`,
 * `expected_version`, `wk_...`): one that does is said as `fallback`, never shown as it came.
 */
export function plain(reason: unknown, fallback: string): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (!r || /`|\b(wk|prj|thr|mem)_|\bwiki[._]|_[a-z]+\b|\u00B7/.test(r)) return fallback;
  return r.charAt(0).toUpperCase() + r.slice(1);
}

/** Who wrote a version, as a person reads it: the member's name, the thread's title, Hive for the hub. */
export function whoWrote(actor: unknown, names: { member: (id: string) => string; thread: (id: string) => string; routine: (id: string) => string }): string {
  const a = (actor ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (a.kind) {
    case "member":
      return names.member(s(a.member)) || t("wiki.by.member");
    case "thread":
      return names.thread(s(a.thread)) || t("wiki.by.agent");
    case "routine":
      return names.routine(s(a.routine)) || t("wiki.by.routine");
    case "outside":
      return s(a.name) || t("wiki.by.outside");
    case "hub":
      return "Hive";
    default:
      return "";
  }
}

// ------------------------------------------------------------------ folders

/** A folder of a tree, by its path (`app.example/spec`); the top for `""`. Null when the tree has none there. */
export function folderAt<P extends Topic>(t: Tree<P>, path: string): Folder<P> | null {
  if (!path) return { path: "", name: "", folders: t.folders, pages: t.rules ? [t.rules, ...t.pages] : t.pages };
  let at: Folder<P> | undefined;
  let list = t.folders;
  for (const p of foldersOf(`${path}/x`)) {
    at = list.find((f) => f.path === p);
    if (!at) return null;
    list = at.folders;
  }
  return at ?? null;
}

/** What a folder holds, as the topic list says it: every page in it and its folders, and whether one wants a look. */
export interface FolderFacts {
  /** Every page in it and its sub-wikis, overview pages left out. */
  pages: number;
  /** The sub-wikis directly in it. */
  folders: number;
  look: boolean;
}

/** What a sub-wiki holds, in words: `5 docs, 1 sub-wiki`; `No docs yet` when it holds nothing. */
export function holdsWords(f: Pick<FolderFacts, "pages" | "folders"> | undefined): string {
  const pages = f?.pages ?? 0;
  const folders = f?.folders ?? 0;
  const parts = [pages ? plural(pages, "doc") : "", folders ? plural(folders, "sub-wiki") : ""].filter(Boolean);
  return parts.length ? parts.join(t("wiki.comma")) : t("wiki.noDocs");
}

/** `1 doc`, `3 docs`. */
export const plural = (n: number, one: "doc" | "sub-wiki"): string => (one === "doc" ? t(n === 1 ? "wiki.n.doc" : "wiki.n.docs", { n }) : t(n === 1 ? "wiki.n.sub" : "wiki.n.subs", { n }));

/**
 * Each folder's facts, by path, worked out once for the whole tree. `look`: whether a page wants someone to look at it
 * (stale, or a watched path touched); an archived page counts, but never wants a look.
 */
export function folderFacts<P extends Topic & { archived?: unknown }>(t: Tree<P>, look: (p: P) => boolean): Map<string, FolderFacts> {
  const out = new Map<string, FolderFacts>();
  const walk = (f: Folder<P>): FolderFacts => {
    // A count takes in pages at any depth and leaves the overview page out (A5).
    const own = listedPages(f);
    const facts: FolderFacts = { pages: own.length, folders: f.folders.length, look: own.some((p) => p.archived !== true && look(p)) };
    for (const sub of f.folders) {
      const s = walk(sub);
      facts.pages += s.pages;
      facts.look ||= s.look;
    }
    out.set(f.path, facts);
    return facts;
  };
  t.folders.forEach(walk);
  return out;
}

/** The page that says what a folder is: `<folder>/index`, live, when there is one. */
export function folderIndex<P extends Topic & { archived?: unknown }>(pages: readonly P[], folder: string): P | null {
  if (!folder) return null;
  const slug = `${folder}/${FOLDER_INDEX}`;
  return pages.find((p) => p.slug === slug && p.archived !== true) ?? null;
}

// ------------------------------------------------------------------ folders kept closed, per wiki

/** Where a wiki's closed folders are kept on this device (`wiki`: its `scopeKey`, a project's id as it ever was). */
export const shutKey = (wiki: string): string => `pill.wiki.shut.${wiki}`;
/** The most closed folders kept for a wiki: a wiki of thousands is still one small entry. */
const SHUT_MOST = 500;

/** The folders the member closed in a wiki, as this device kept them; none when it can't be read. */
export function readShut(store: Pick<Storage, "getItem"> | null | undefined, wiki: string): Set<string> {
  return readKept(store, shutKey(wiki));
}

/** Keeps the closed folders on this device; private browsing or a full store keeps nothing, and says nothing. */
export function writeShut(store: Pick<Storage, "setItem" | "removeItem"> | null | undefined, wiki: string, shut: ReadonlySet<string>): void {
  writeKept(store, shutKey(wiki), shut);
}

/** A list of sub-wiki paths kept on this device under `key`; none when it can't be read. */
export function readKept(store: Pick<Storage, "getItem"> | null | undefined, key: string): Set<string> {
  try {
    const raw = store?.getItem(key);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(v) ? v.filter((f): f is string => typeof f === "string" && f.length <= SLUG_MOST).slice(0, SHUT_MOST) : []);
  } catch {
    return new Set();
  }
}

/** Keeps a list of sub-wiki paths under `key`; an empty one keeps nothing. */
export function writeKept(store: Pick<Storage, "setItem" | "removeItem"> | null | undefined, key: string, paths: ReadonlySet<string>): void {
  try {
    if (!paths.size) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify([...paths].slice(0, SHUT_MOST)));
  } catch {
    /* kept for this visit only */
  }
}

/** The closed folders with every folder `slug` sits in opened, so a page opened by its address is seen in its place. */
export function opened(shut: ReadonlySet<string>, path: string, isFolder = false): Set<string> | null {
  const up = isFolder ? [...foldersOf(path), path].filter(Boolean) : foldersOf(path);
  if (!up.some((f) => shut.has(f))) return null;
  const next = new Set(shut);
  for (const f of up) next.delete(f);
  return next;
}

// ------------------------------------------------------------------ moving a page or a folder

/** What stops a move: what it is, for a screen that says it its own way, and the sentence. */
export type MoveFault = { kind: "taken" | "too_far" | "itself" | "other"; why: string };

export function moveProblem(from: string, to: string, pages: readonly Topic[], folder = false, rules = true): string {
  return moveFault(from, to, pages, folder, rules)?.why ?? "";
}

/**
 * What is wrong with a move; null when it may be sent. `from`: the page's slug, or with `folder` the folder
 * moved; `to`: where it goes. `pages`: the wiki's pages, archived ones too (none may be written over). `rules`: the
 * wiki keeps a fixed Rules page (a project's); in a contact's, `rules` moves like any page.
 */
export function moveFault(from: string, to: string, pages: readonly Topic[], folder = false, rules = true): MoveFault | null {
  const other = (why: string): MoveFault => ({ kind: "other", why });
  const x = to.trim().replace(/\/+$/, "");
  if (!x) return other(folder ? t("wiki.move.whereFolder") : t("wiki.move.whereDoc"));
  if (rules && isRules(from)) return other(t("wiki.move.rulesStay"));
  if (rules && isRules(x)) return other(t("wiki.move.rulesPlace"));
  if (x === from) return other(t("wiki.move.isNow"));
  const shape = slugProblem(x);
  if (shape) return { kind: /[^/]/.test(x) && (x.length > SLUG_MOST || x.split("/").length > SLUG_DEPTH) ? "too_far" : "other", why: shape };
  if (folder && (x + "/").startsWith(from + "/")) return { kind: "itself", why: t("wiki.move.itself") };
  const slugs = new Set(pages.map((p) => text(p.slug)));
  if (!folder) return slugs.has(x) ? { kind: "taken", why: t("wiki.move.taken") } : null;
  // Each page under the folder lands at the same place under the new one (`pill_proto::wiki::wiki_move_targets`):
  // none on any page there now, archived ones and pages this same move takes away included, and none at a slug a new
  // page may not take.
  const moving = [...slugs].filter((s) => s === from || s.startsWith(`${from}/`));
  if (!moving.length) return other(t("wiki.move.nothing"));
  if (moving.length > MOVE_MOST) return other(t("wiki.move.most", { most: MOVE_MOST, n: moving.length }));
  for (const s of moving) {
    const next = x + s.slice(from.length);
    if (slugs.has(next)) return { kind: "taken", why: t("wiki.move.takenAt", { slug: next }) };
    if (SLUG.test(next)) continue;
    if (next.length > SLUG_MOST || next.split("/").length > SLUG_DEPTH) return { kind: "too_far", why: t("wiki.move.tooFar", { slug: next }) };
    return other(t("wiki.move.oldName", { slug: s }));
  }
  return null;
}

/** The most pages one move takes (`pill_record::reduce::wiki::WIKI_MOVE_MOST`). */
export const MOVE_MOST = 500;

/** How a move went, as the screen says it. */
export type MoveOutcome =
  /** Moved now: where the page (or the folder's first page) is, and how many other pages had their links updated. */
  | { kind: "moved"; to: string; pages: number; relinked: number }
  /** Sent to the member to approve first (a pinned page, or links in one): the ask it is waiting on. */
  | { kind: "asked"; ask: string }
  | { kind: "refused"; why: string };

/** A move's answer, read: moved, sent to Needs You, or refused (said plainly, never as the record wrote it). */
export function moveOutcome(answer: { ok: boolean; reason?: unknown; output?: unknown }, from: string, to: string, folder = false): MoveOutcome {
  const fallback = t("wiki.move.notMoved");
  if (!answer.ok) return { kind: "refused", why: plain(answer.reason, fallback) };
  const o = (answer.output ?? {}) as Record<string, unknown>;
  if (o.kind === "raised") {
    const ask = (o.ask ?? {}) as Record<string, unknown>;
    return { kind: "asked", ask: text(ask.id) };
  }
  if (o.kind === "wiki_moved") {
    const moved = Array.isArray(o.moved) ? (o.moved as Array<Record<string, unknown>>) : [];
    const relinked = Array.isArray(o.relinked) ? o.relinked.length : 0;
    const target = to.trim().replace(/\/+$/, "");
    const own = moved.find((m) => text(m.from) === from);
    return { kind: "moved", to: folder ? target : text(own?.to) || target, pages: moved.length || 1, relinked };
  }
  return { kind: "refused", why: fallback };
}


// ------------------------------------------------------------------ the list's breakpoints (slices Wiki 4 and 5)

/** Under this width of the Wiki's pane "Edit" (an archived doc's "Unarchive") leaves the bar for "More". */
export const EDIT_MIN = 480;
/** Under this width of the Wiki's pane the list, Hive Review with it, goes behind "Docs". */
export const LIST_MIN = 720;
/** From this width of the Wiki's pane "On this doc" is a 200px column in the margin; under it, a menu in the bar. */
export const TOC_MIN = 1520;

/** How the Wiki lays out at a pane width (0: not measured yet, read as wide). */
export function wikiLayout(pane: number): { edit: boolean; list: boolean; tocColumn: boolean } {
  const w = pane > 0 ? pane : Number.POSITIVE_INFINITY;
  return { edit: w >= EDIT_MIN, list: w >= LIST_MIN, tocColumn: w >= TOC_MIN };
}

// ------------------------------------------------------------------ sub-wikis open and closed in the list

/** How many levels a nested sub-wiki's name steps in, 12px each (B9; A19 point 21): it stops after four. */
export const STEP_MOST = 4;
/** How far a row's name steps in at a depth (0: a page at the top or a section's own rows). */
export const stepOf = (depth: number): number => Math.max(0, Math.min(STEP_MOST, depth));

/** Whether a sub-wiki is on the way to what is on show: the page or sub-wiki at `current` sits in it. */
export function onWay(path: string, current: string | null | undefined): boolean {
  return !!path && !!current && (current + "/").startsWith(path + "/") && current !== path;
}

/** Where a wiki's opened nested sub-wikis are kept on this device (A19 point 14; `wiki`: its `scopeKey`). */
export const openKey = (wiki: string): string => `pill.wiki.open.${wiki}`;

/**
 * Whether a nested sub-wiki is open in the list (A19 point 14): one the member closed stays closed, one they opened
 * stays open, both kept on the device for each project; every other starts closed, except those on the way to what is
 * on show (`current`: the page's slug, or the sub-wiki's path).
 */
export function nestOpen(path: string, current: string | null | undefined, open: ReadonlySet<string>, shut: ReadonlySet<string>): boolean {
  if (shut.has(path)) return false;
  if (open.has(path)) return true;
  return onWay(path, current) || path === current;
}

/** The two sets with one sub-wiki opened or closed by the member. */
export function toggled(path: string, on: boolean, open: ReadonlySet<string>, shut: ReadonlySet<string>): { open: Set<string>; shut: Set<string> } {
  const o = new Set(open);
  const s = new Set(shut);
  if (on) {
    o.add(path);
    s.delete(path);
  } else {
    s.add(path);
    o.delete(path);
  }
  return { open: o, shut: s };
}

// ------------------------------------------------------------------ places, as words

/** A sub-wiki's name from its path: its last address part in words (A5). */
export const subName = (path: string): string => (path ? folderName(path.slice(path.lastIndexOf("/") + 1)) : "");

/** The names of every sub-wiki on a path, from the top down: `runbooks/recovery` is Runbooks, Recovery. */
export const placeNames = (path: string): string[] => (path ? path.split("/").map(folderName) : []);

/**
 * Where something sits, said in a line (UNIFIED_SPEC 7.9, "Search"; A19 point 23): `Top of the wiki`, `Runbooks,
 * Recovery`, and a place more than three deep with its middle folded (`Runbooks, …, Drills`). `whole` reads it out.
 */
export function placeWords(path: string): { shown: string; whole: string } {
  const names = placeNames(path);
  if (!names.length) return { shown: t("wiki.move.top"), whole: t("wiki.move.top") };
  const whole = joinList(names);
  return { shown: names.length > 3 ? joinList([names[0]!, "…", names[names.length - 1]!]) : whole, whole };
}

/** What a hit or a place says under its name: the page's place, or for a sub-wiki `Sub-wiki in Runbooks`. */
export function hitPlace(path: string, isFolder: boolean): { shown: string; whole: string } {
  const where = folderOf(path);
  if (!isFolder || !where) return placeWords(where);
  const p = placeWords(where);
  return { shown: t("wiki.move.subIn", { place: p.shown }), whole: t("wiki.move.subIn", { place: p.whole }) };
}

const folderOf = (slug: string): string => (slug.includes("/") ? slug.slice(0, slug.lastIndexOf("/")) : "");

/** One hit of a search: a sub-wiki by its path, or a page. */
export type Hit<P> = { kind: "folder"; path: string; name: string } | { kind: "page"; page: P };

/**
 * A search over pages and sub-wikis (A19 point 23): sub-wikis whose name matches, then pages by title; the status
 * line counts both. `pages` is what the list holds (the archived ones only while shown).
 */
export function searchWiki<P extends Topic & { summary?: unknown; body?: unknown }>(pages: readonly P[], query: string): { hits: Hit<P>[]; status: string } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { hits: [], status: "" };
  const folders = new Set<string>();
  for (const p of pages) for (const f of foldersOf(text(p.slug))) folders.add(f);
  const subs = [...folders].filter((f) => words.every((w) => subName(f).toLowerCase().includes(w) || f.slice(f.lastIndexOf("/") + 1).includes(w)));
  subs.sort((a, b) => subName(a).localeCompare(subName(b)) || a.localeCompare(b));
  const found = pages.filter((p) => !isOverview(p.slug) && matches(p, query)).sort((a, b) => text(a.title).localeCompare(text(b.title)));
  const hits: Hit<P>[] = [...subs.map((path) => ({ kind: "folder" as const, path, name: subName(path) })), ...found.map((page) => ({ kind: "page" as const, page }))];
  const status = !hits.length ? t("wiki.noMatch") : [found.length ? plural(found.length, "doc") : "", subs.length ? plural(subs.length, "sub-wiki") : ""].filter(Boolean).join(t("wiki.comma"));
  return { hits, status };
}

// ------------------------------------------------------------------ the trail

/** One part of a trail: a sub-wiki's name and its path. */
export interface TrailPart {
  name: string;
  folder: string;
}

/**
 * The trail above a page or a sub-wiki (UNIFIED_SPEC 7.9, "Trail"): one part for each sub-wiki it sits in, from the
 * top down; none for a page at the top. Past four parts the middle ones fold into one "…" (`folded`), the first and
 * the last two staying.
 */
export function trailOf(path: string): { head: TrailPart[]; folded: TrailPart[]; tail: TrailPart[] } {
  // A page's sub-wikis, or a sub-wiki's own above it: either way every part of the path but its last.
  const parts = foldersOf(path).map((f) => ({ name: subName(f), folder: f }));
  if (parts.length <= 4) return { head: parts, folded: [], tail: [] };
  return { head: parts.slice(0, 1), folded: parts.slice(1, -2), tail: parts.slice(-2) };
}

// ------------------------------------------------------------------ the move picker (A19 points 13, 15 to 18)

/** One place a page can move to: `""` is the top of the wiki. `depth`: how many sub-wikis deep (0 at the top). */
export interface Place {
  path: string;
  name: string;
  depth: number;
  /** Where it sits, for the phone's second line and the radio's whole name: `In Runbooks, Recovery`. */
  within: string;
}

/** The most sub-wikis a page sits in (a slug has at most six parts). */
export const DEPTH_MOST = SLUG_DEPTH - 1;
/** The longest a new sub-wiki's name may be, as typed. */
export const NEW_NAME_MOST = 60;
/** From this many places the picker has a search field above them (A19 point 18). */
export const PLACES_SEARCH_FROM = 12;

/**
 * Every place, in list order: the top of the wiki, then every sub-wiki (Playbooks first, then by name, each followed
 * by its own). `folder`: a sub-wiki being moved, so neither it nor what is inside it is offered.
 */
export function placesOf<P extends Topic>(x: Tree<P>, folder?: string): Place[] {
  const out: Place[] = [{ path: "", name: t("wiki.move.top"), depth: 0, within: "" }];
  const walk = (f: Folder<P>, depth: number) => {
    if (folder && (f.path === folder || f.path.startsWith(folder + "/"))) return;
    const up = folderOf(f.path);
    out.push({ path: f.path, name: f.name, depth, within: up ? t("wiki.move.in", { places: joinList(placeNames(up)) }) : "" });
    f.folders.forEach((s) => walk(s, depth + 1));
  };
  x.folders.forEach((f) => walk(f, 1));
  return out;
}

/** A place's whole name for its radio: `Drills, in Runbooks, Recovery`. */
export const placeLabel = (p: Place): string => (p.within ? t("wiki.placeIn", { name: p.name, place: `${p.within.charAt(0).toLowerCase()}${p.within.slice(1)}` }) : p.name);

/**
 * What is wrong with a new sub-wiki's name under a place, in words; empty when it may be added. The address part is
 * made from the words as a page's is (`slugFrom`).
 */
export const newSubProblem = (name: string, under: string): string => newSubFault(name, under)?.why ?? "";

/** The same, with which it is, so nothing is told by its words: `deep` is wrong before anything is typed. */
export function newSubFault(name: string, under: string): { kind: "deep" | "name"; why: string } | null {
  if (placeNames(under).length >= DEPTH_MOST) return { kind: "deep", why: t("wiki.move.deepMost") };
  if (!name.trim()) return { kind: "name", why: t("wiki.move.needName") };
  if (!slugFrom(name)) return { kind: "name", why: t("wiki.move.useLetters") };
  return null;
}

/** A new sub-wiki's path under a place. */
export const newSubPath = (name: string, under: string): string => (under ? `${under}/${slugFrom(name)}` : slugFrom(name));

/** What the picker's own line says of a place just made: `Drills is made when the doc moves in.` */
export const madeWords = (name: string, folder: boolean): string => t(folder ? "wiki.move.madeDocs" : "wiki.move.madeDoc", { name });
export const alreadyWords = (name: string): string => t("wiki.move.already", { name });

/**
 * Whether a move may go, and what the picker says when not: `off` while nothing would change or the place already
 * holds a page at that address, `why` the sentence (empty while nothing would change). `name`: the last address part,
 * as "Name in the address" holds it; leaving it alone renames nothing.
 */
export function pickProblem(from: string, place: string, name: string, pages: readonly Topic[], folder = false, rules = true): { off: boolean; why: string } {
  const n = name.trim().toLowerCase();
  if (!n) return { off: true, why: folder ? t("wiki.move.subAddress") : t("wiki.move.docAddress") };
  if (n.includes("/") || !NAME.test(n) || n.includes("..")) return { off: true, why: t("wiki.move.shape") };
  const to = place ? `${place}/${n}` : n;
  if (to === from) return { off: true, why: "" };
  const p = moveFault(from, to, pages, folder, rules);
  if (!p) return { off: false, why: "" };
  if (p.kind === "taken") return { off: true, why: t("wiki.move.placeTaken") };
  if (p.kind === "too_far") {
    // Which of the two: an address longer than the record takes, or one more parts deep than it takes.
    const moving = folder ? pages.map((x) => text(x.slug)).filter((x) => x === from || x.startsWith(`${from}/`)) : [from];
    const deep = moving.some((x) => (to + x.slice(from.length)).split("/").length > SLUG_DEPTH);
    return { off: true, why: deep ? t("wiki.move.tooDeep") : t("wiki.move.tooLong") };
  }
  if (p.kind === "itself") return { off: true, why: t("wiki.move.subItself") };
  return { off: true, why: p.why };
}

/** The picker's title: `Move to`, or for a sub-wiki how many pages move (A19 point 13). */
export const pickerTitle = (folder: boolean, pages: number): string => (folder ? t("wiki.move.nTo", { docs: plural(pages, "doc") }) : t("wiki.moveTo"));

/** A move's outcome as its toast says it (A19 point 16): `Moved to Recovery`, `The doc did not move`. */
export function moveToast(ok: boolean, to: string, folder = false): string {
  if (!ok) return folder ? t("wiki.move.docsNot") : t("wiki.move.docNot");
  // A page or a sub-wiki is now at `to`: the place it moved into is everything before its last part.
  const into = folderOf(to);
  return into ? t("wiki.move.movedTo", { place: subName(into) }) : t("wiki.move.movedTop");
}

// ------------------------------------------------------------------ Hive Review (slice Wiki 9; R16)

/** The bar button's title while a schedule is on: `Scheduled every day`; none while off. */
export function scheduleTitle(cadence: unknown): string {
  const k = cadenceOf(cadence);
  if (k === "off") return "";
  const w = cadenceWords(k);
  return t("wiki.scheduled", { cadence: `${w.charAt(0).toLowerCase()}${w.slice(1)}` });
}

/** What became of a start, as the line under the buttons says it. */
export type StartSaid = "" | "starting" | "started" | "running" | "failed";

export const START_WORDS: Readonly<Record<Exclude<StartSaid, "">, string>> = {
  get starting() { return t("wiki.start.starting"); },
  get started() { return t("wiki.start.started"); },
  get running() { return t("wiki.start.running"); },
  get failed() { return t("wiki.start.failed"); },
};

/** A start's answer, read: started now, already under way, or failed (with the hub's plain reason when it gave one). */
export function startOutcome(answer: { ok: boolean; reason?: unknown; output?: unknown }): { said: Exclude<StartSaid, "" | "starting">; thread: string; why: string } {
  if (!answer.ok) return { said: "failed", thread: "", why: plain(answer.reason, START_WORDS.failed) };
  const o = (answer.output ?? {}) as Record<string, unknown>;
  return { said: o.started === false ? "running" : "started", thread: text(o.thread), why: "" };
}

/** The toast for a start that answered after the sheet was left. */
export const startToast = (said: Exclude<StartSaid, "" | "starting">): string =>
  said === "started" ? t("wiki.start.reviewStarted") : said === "running" ? t("wiki.start.reviewRunning") : t("wiki.start.reviewNot");

/**
 * A typed "New sub-wiki" name under the chosen place, resolved as Add resolves it (A19 point 17): the new place's
 * path, the place already there when one has that path, or why it can't be added.
 */
export function resolveAdd(typed: string, chosen: string, places: readonly Place[]): { path: string; existing: Place | null; why: "" } | { path: null; existing: null; why: string } {
  const why = newSubProblem(typed, chosen);
  if (why) return { path: null, existing: null, why };
  const path = newSubPath(typed, chosen);
  return { path, existing: places.find((p) => p.path === path) ?? null, why: "" };
}

/**
 * The move as it is sent: the place it goes into (`dest`, resolved by the caller in the same step, never read back from
 * a signal just written), the last address part, and whether it may go. `to` is the whole new address.
 */
export function planMove(from: string, dest: string, name: string, pages: readonly Topic[], folder = false, rules = true): { off: boolean; why: string; to: string } {
  const n = name.trim().toLowerCase();
  const pr = pickProblem(from, dest, n, pages, folder, rules);
  return { ...pr, to: dest ? `${dest}/${n}` : n };
}

/** Whether what the Wiki shows changed: a same-address `go()` hands the effect a new pair with the same two values. */
export function addressChanged(v: readonly [string | null, string | null], was: readonly [string | null, string | null] | undefined): boolean {
  return !was || v[0] !== was[0] || v[1] !== was[1];
}

/** One item of a "More" menu, or `"-"` for a rule between groups (the kit's `MenuLine`). */
export type MoreLine = { value: string; label: string; sub?: string; disabled?: boolean } | "-";

/**
 * A sub-wiki's "More" (A19 point 13; Hive's ruling on Review 1 P2-4): "Move folder" for one that may move, then its
 * overview page's actions. With no overview, "Write an overview". With one, "Edit the overview" and what a page's
 * "More" offers for it ("History", "About the overview", "Mark as checked", "Flag as out of date", "Archive"), so a
 * written overview is never out of reach; an archived one offers "Unarchive". Last, a new page in the sub-wiki.
 */
export function subWikiMore(o: {
  folder: string;
  movable: boolean;
  overview: { archived?: unknown; version?: unknown } | null;
  online: boolean;
  history: boolean;
  about: boolean;
  /** A project's wiki, where `playbooks` holds its playbooks; a contact's has none. */
  playbooks?: boolean;
}): MoreLine[] {
  const off = !o.online;
  const out: MoreLine[] = [];
  if (o.movable) out.push({ value: "move", label: t("wiki.ov.moveFolder"), disabled: off }, "-");
  if (!o.overview) out.push({ value: "overview", label: t("wiki.ov.write"), disabled: off });
  else if (o.overview.archived === true) {
    out.push({ value: "ov-history", label: o.history ? t("wiki.ov.hideHistory") : t("wiki.ov.history"), sub: t("wiki.version", { n: String(Number(o.overview.version ?? 0)) }) });
    out.push({ value: "ov-unarchive", label: t("wiki.ov.unarchive"), disabled: off });
  } else {
    out.push({ value: "ov-edit", label: t("wiki.ov.edit"), disabled: off });
    out.push({ value: "ov-history", label: o.history ? t("wiki.ov.hideHistory") : t("wiki.ov.history"), sub: t("wiki.version", { n: String(Number(o.overview.version ?? 0)) }) });
    out.push({ value: "ov-about", label: o.about ? t("wiki.ov.hideAbout") : t("wiki.ov.about") }, "-");
    out.push({ value: "ov-verify", label: t("wiki.ov.check"), disabled: off }, { value: "ov-flag", label: t("wiki.ov.flag"), disabled: off });
    out.push("-", { value: "ov-archive", label: t("wiki.ov.archive"), disabled: off });
  }
  out.push("-", { value: "new", label: o.playbooks !== false && o.folder === PLAYBOOKS ? t("wiki.newPlaybook") : t("wiki.ov.newDoc"), disabled: off });
  return out;
}
