// Prompt snippets (waves/active #45451): words the member saves once and puts in again from the composer's `/` list, a
// set for each project and one for Home. Kept on this device (`pill:snippets:<project>` or `pill:snippets:home`), read
// as signals so every list follows a change, and from another tab as soon as it writes. Storage that refuses (a
// private window, a full disk) keeps them on this page only.
//
// Where the hub keeps snippets for every device (`synced_snippets`, C12), what is here is this device's copy of the
// hub's, read with no line too: one the hub has says so (`Snippet.hub`), one it does not yet have is sent it, and the
// hub's own are put in as they come (`syncSnippetsWith`). It knows no engine: `composerSync.ts` gives it the hub.

import { createSignal, runWithOwner, untrack, type Accessor, type Setter } from "solid-js";
import { fingerprint } from "../../draftJournal";
import { RESERVED_SLUGS } from "./registry";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/composer";

const PREFIX = "pill:snippets:";
/** The longest slug: what follows `/` stays short. */
export const SLUG_MOST = 32;
export const TITLE_MOST = 80;

export interface Snippet {
  id: string;
  title: string;
  /** What `/` reaches it by (lowercase letters, digits and dashes); empty: found by its title only. */
  slug: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  /** The hub's own of it: its id there, a fingerprint of what both had last (another now: changed here since), and the
   *  hub's revision of that. */
  hub?: { id: string; is: string; rev: number };
}

/** Whose snippets: a project's, by its id, or Home's. */
export const snippetScope = (project: string | null | undefined): string => project || "home";

const versions = new Map<string, [Accessor<number>, Setter<number>]>();
function versionOf(name: string): [Accessor<number>, Setter<number>] {
  let v = versions.get(name);
  if (!v) {
    v = runWithOwner(null, () => createSignal(0, { ownedWrite: true }))!;
    versions.set(name, v);
  }
  return v;
}
const bump = (name: string) => versionOf(name)[1]((v) => v + 1);

/** What this page holds of each scope: what storage gave, or what was written when storage refused it. */
const held = new Map<string, { raw: string | null; items: Snippet[]; pageOnly?: boolean }>();

function local(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readRaw(name: string): string | null {
  try {
    return local()?.getItem(name) ?? null;
  } catch {
    return null;
  }
}

/** A stored snippet as the app reads it, or null for one it cannot (written by hand, cut short). */
function readSnippet(v: unknown): Snippet | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.body !== "string") return null;
  const title = typeof o.title === "string" && o.title.trim() ? o.title.trim() : firstLine(o.body) || "Snippet";
  const at = typeof o.createdAt === "number" ? o.createdAt : 0;
  const hub = o.hub as { id?: unknown; is?: unknown; rev?: unknown } | null | undefined;
  const kept = hub && typeof hub.id === "string" && typeof hub.is === "string" ? { hub: { id: hub.id, is: hub.is, rev: typeof hub.rev === "number" ? hub.rev : 0 } } : {};
  return { id: o.id, title, slug: typeof o.slug === "string" ? normalizeSlug(o.slug) : "", body: o.body, createdAt: at, updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : at, ...kept };
}

function parse(raw: string | null): Snippet[] {
  if (!raw) return [];
  try {
    const got = JSON.parse(raw) as unknown;
    return Array.isArray(got) ? got.map(readSnippet).filter((s): s is Snippet => !!s) : [];
  } catch {
    return [];
  }
}

/** The snippets of `scope`, oldest first; read in a tracked scope, it follows every change. */
export function snippetsOf(scope: string): Snippet[] {
  const name = PREFIX + scope;
  versionOf(name)[0]();
  const had = held.get(name);
  const raw = readRaw(name);
  // Storage refused the last write: this page keeps what it wrote, until another tab writes.
  if (had?.pageOnly || (had && had.raw === raw)) return had!.items;
  const items = parse(raw);
  held.set(name, { raw, items });
  return items;
}

function write(scope: string, items: Snippet[]): void {
  const name = PREFIX + scope;
  const raw = items.length ? JSON.stringify(items) : null;
  let kept = false;
  try {
    const l = local();
    if (l) {
      if (raw === null) l.removeItem(name);
      else l.setItem(name, raw);
      kept = true;
    }
  } catch {
    kept = false;
  }
  held.set(name, { raw, items, pageOnly: !kept });
  bump(name);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.storageArea && e.storageArea !== local()) return;
    // What is kept of the hub goes only as another tab signs this device out: nothing of the hub's is put back after.
    if (e.key === null || (e.key === MARK && e.newValue === null)) syncSnippetsWith(null);
    if (e.key === null) {
      held.clear();
      for (const name of versions.keys()) bump(name);
      return;
    }
    if (!e.key.startsWith(PREFIX)) return;
    ackedBeside(e.oldValue, e.newValue);
    held.delete(e.key);
    bump(e.key);
  });
}

/** A slug as it may be: lowercase letters, digits and single dashes, at most `SLUG_MOST` long, no dash at either end. */
export function normalizeSlug(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SLUG_MOST)
    .replace(/-+$/, "");
}

/**
 * A slug no other snippet of the scope has and no command of the app's takes: `deploy`, else `deploy-2`, `deploy-3`…
 * cut to fit. Empty stays empty.
 */
export function uniqueSlug(slug: string, taken: Iterable<string>, reserved: readonly string[] = RESERVED_SLUGS): string {
  const base = normalizeSlug(slug);
  if (!base) return "";
  const used = new Set([...taken, ...reserved]);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const tail = `-${n}`;
    const next = `${base.slice(0, SLUG_MOST - tail.length).replace(/-+$/, "")}${tail}`;
    if (!used.has(next)) return next;
  }
}

const firstLine = (body: string): string => body.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, TITLE_MOST) ?? "";

/** How many lines a snippet's words hold. */
export const snippetLines = (body: string): number => (body ? body.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n").length : 0);

/** `6 lines`, `1 line`: a snippet's token in the lists. */
export const linesWord = (body: string): string => {
  const n = snippetLines(body);
  return n === 1 ? t("composer.paste.line") : t("composer.paste.lines", { n: String(n) });
};

let made = 0;
const snippetId = () => `snp_${Date.now().toString(36)}${(++made).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export interface SnippetInput {
  /** Left out: a new one. */
  id?: string;
  title: string;
  slug: string;
  body: string;
}

/**
 * Saves a snippet in `scope`, new or changed: its title trimmed (its first line when it has none), its slug made one
 * of its own (`uniqueSlug`). Nothing for a body of only space. The snippet as saved.
 */
export function saveSnippet(scope: string, input: SnippetInput, now = Date.now()): Snippet | null {
  const body = input.body.replace(/\r\n?/g, "\n");
  if (!body.trim()) return null;
  const all = snippetsOf(scope);
  const was = input.id ? all.find((s) => s.id === input.id) : undefined;
  const title = (input.title.trim() || firstLine(body) || "Snippet").slice(0, TITLE_MOST);
  const slug = uniqueSlug(input.slug, all.filter((s) => s.id !== was?.id).map((s) => s.slug));
  const saved: Snippet = { id: was?.id ?? snippetId(), title, slug, body, createdAt: was?.createdAt ?? now, updatedAt: now, ...(was?.hub ? { hub: was.hub } : {}) };
  write(scope, was ? all.map((s) => (s.id === was.id ? saved : s)) : [...all, saved]);
  tell(saved.id);
  return saved;
}

/** Takes a snippet off; it and where it stood, for an Undo. */
export function deleteSnippet(scope: string, id: string): { snippet: Snippet; at: number } | null {
  const all = snippetsOf(scope);
  const at = all.findIndex((s) => s.id === id);
  if (at < 0) return null;
  const snippet = all[at]!;
  // Said as removed before it is out of the list, or the hub's own would be put back in.
  if (snippet.hub) keepMark({ ...mark(), gone: [...mark().gone.filter((g) => g !== snippet.hub!.id), snippet.hub.id] });
  write(scope, all.filter((s) => s.id !== id));
  unrefuse(id);
  if (snippet.hub) tell(id);
  return { snippet, at };
}

/** Puts a snippet taken off back where it stood; its slug made its own again if another took it meanwhile. */
export function restoreSnippet(scope: string, snippet: Snippet, at: number): void {
  const all = snippetsOf(scope);
  if (all.some((s) => s.id === snippet.id)) return;
  const slug = uniqueSlug(snippet.slug, all.map((s) => s.slug));
  const next = [...all];
  const { hub, ...own } = snippet;
  // The hub not told yet that it went: it is still the hub's own. Else a new one there.
  const still = !!hub && mark().gone.includes(hub.id) && !removing.has(hub.id);
  if (still) keepMark({ ...mark(), gone: mark().gone.filter((g) => g !== hub.id) });
  next.splice(Math.max(0, Math.min(at, next.length)), 0, { ...own, slug, ...(still ? { hub } : {}) });
  write(scope, next);
  tell(snippet.id);
}

/** The snippets `query` finds (in a title, a slug or the words), as they are kept. */
export function searchSnippets(list: readonly Snippet[], query: string): Snippet[] {
  const q = query.trim().toLowerCase().replace(/^\/+/, "");
  if (!q) return [...list];
  return list.filter((s) => s.title.toLowerCase().includes(q) || s.slug.includes(q) || s.body.toLowerCase().includes(q));
}

// ------------------------------------------------------------ the hub's (`synced_snippets`)

/** The longest prompt the hub keeps, in UTF-8 bytes (`SNIPPET_BODY_MOST`). */
const BODY_MOST = 16_384;

/** A `snippet` row, as the hub sends it. */
export interface SnippetRow {
  id: string;
  rev: number;
  project?: string | null;
  title: string;
  slug?: string;
  body: string;
  created_at: number;
  updated_at: number;
}
export type SnippetAnswer = { ok: true; rev: number; output?: unknown } | { ok: false; reason?: string; rejected?: { why?: unknown } };

export interface SnippetPort {
  /** Whether the hub offers snippets on it. */
  on(): boolean;
  /** Whether the line is open and this device's copy caught up. */
  ready(): boolean;
  /** Which hub this is; null while not known. */
  hub(): string | null;
  /** Whether this tab is the one, of this browser's, that sends what another page left unsent. */
  leads(): boolean;
  /** Every snippet the hub holds; null while the copy has not said. */
  rows(): SnippetRow[] | null;
  /** The revision this device's copy of them is known to have come to: what the hub took after it, the copy may lack. */
  rev(): number;
  send(name: string, args: Record<string, unknown>): Promise<SnippetAnswer>;
}

/** What is kept beside the snippets: the hub those marked `hub` are of, once this device's own were given to it, and the
 *  ids there of those deleted here that it has not let go of yet. */
interface Mark {
  of: string;
  gone: string[];
}
const MARK = "pill:snippets-hub";
/** A snippet no page of this browser has sent for this long was left by one that closed. */
const LEFT_MS = 10_000;

let port: SnippetPort | null = null;
/** The snippets saved or changed on this page (by id) the hub is yet to be told of. */
const mine = new Set<string>();
/** Which save of each on this page is the last (`tell`). */
const saves = new Map<string, number>();
/** Those being sent, and what of each the hub refused, and why: not sent again until it changes. */
const sending = new Set<string>();
const refused = new Map<string, { is: string; why: string }>();
/** Moved on as `refused` changes, or the hub these are kept on: what reads it follows (`snippetNotSynced`). */
const [refusals, setRefusals] = runWithOwner(null, () => createSignal(0, { ownedWrite: true }))!;
const refusalsMoved = () => setRefusals((n) => n + 1);
const refuse = (id: string, no: { is: string; why: string }) => (refused.set(id, no), refusalsMoved());
const unrefuse = (id: string) => void (refused.delete(id) && refusalsMoved());
/** Those whose slug the hub said is another's, with nobody waiting to choose one, and what the copy had come to then: sent
 *  again once it comes on and shows that other, as the same snippet or under a slug of its own. */
const clashed = new Map<string, { slug: string; rev: number }>();
/** Those new to the hub it took from this page, by their id there: at which revision, and which the copy showed as each was
 *  sent. Once the copy has come to that, one just like it that another device gave first is the one kept (`settleTwins`). */
const given = new Map<string, { rev: number; seen: Set<string> }>();
/** Every one given to the hub by this page, by its id there: none of them is another device's. */
const gaveHere = new Set<string>();
/** Being removed on the hub, and removed: its copy here may yet have to say so. */
const removing = new Set<string>();
/** The revision the hub last answered this page, or another tab of this browser's, with of each, by its id there, since the
 *  line last opened (`snippetsLineOpened`): the copy is behind on it until it has come to that, and it is kept no longer. */
const acked = new Map<string, number>();
/** Those kept here at a revision the hub, caught up with, has not come to, and that no page here heard it say: the hub is
 *  back at an older copy of its own (a backup put back), and has none of what it took since. */
const undone = new Set<string>();
/** Something the last look found waits for the copy to come on. */
let awaits = false;
/** Who waits to hear whether the hub took a snippet as it was saved (`saves`): told why not, or nothing. */
const waiting = new Map<string, Array<{ save: number; done: (why: string) => void }>>();
let pageMark: Mark | null = null;
/** What was left unsent is to go, once the copy has said what the hub holds. */
let owed = false;
/** Until what was changed too lately to say it was left (`LEFT_MS`) is looked at again. */
let leftTimer: ReturnType<typeof setTimeout> | null = null;

function mark(): Mark {
  if (pageMark) return pageMark;
  try {
    const got = JSON.parse(readRaw(MARK) ?? "null") as Partial<Mark> | null;
    return { of: typeof got?.of === "string" ? got.of : "", gone: Array.isArray(got?.gone) ? got.gone.filter((g): g is string => typeof g === "string") : [] };
  } catch {
    return { of: "", gone: [] };
  }
}

function keepMark(m: Mark): void {
  pageMark = null;
  try {
    const l = local();
    if (!l) throw new Error("no storage");
    l.setItem(MARK, JSON.stringify(m));
  } catch {
    // Storage refused: this page's own.
    pageMark = m;
  }
}

const says = (s: Pick<Snippet, "title" | "slug" | "body">) => fingerprint(JSON.stringify([s.title, s.slug, s.body]));
const changedHere = (s: Snippet) => !!s.hub && s.hub.is !== says(s);
const asSnippet = (row: SnippetRow, id = row.id): Snippet => {
  const s = { id, title: row.title, slug: row.slug ?? "", body: row.body, createdAt: row.created_at, updatedAt: row.updated_at };
  return { ...s, hub: { id: row.id, is: says(s), rev: row.rev } };
};
/** The latest revision of a snippet this browser knows the hub took. */
const knownRev = (hub: { id: string; rev?: number }) => Math.max(acked.get(hub.id) ?? 0, hub.rev ?? 0);
/** Whether the copy has yet to come to what the hub last took of a snippet from this browser. */
function isBehind(hub: { id: string; rev?: number }): boolean {
  const behind = knownRev(hub) > port!.rev();
  awaits ||= behind;
  return behind;
}
/** Another tab wrote a place's snippets: the revisions new in them are the hub's word to it, which this page's copy may
 *  not have come to. */
function ackedBeside(was: string | null, now: string | null): void {
  if (!port) return;
  const had = new Map(parse(was).map((s) => [s.hub?.id, s.hub?.rev ?? 0]));
  for (const { hub } of parse(now)) if (hub && hub.rev > (had.get(hub.id) ?? 0)) acked.set(hub.id, knownRev(hub));
}
const scopesHere = (): string[] => {
  const names = new Set([...held.keys()]);
  const l = local();
  try {
    for (let i = 0; l && i < l.length; i++) names.add(l.key(i) ?? "");
  } catch {
    /* storage refused */
  }
  return [...names].filter((n) => n.startsWith(PREFIX)).map((n) => n.slice(PREFIX.length));
};
const live = () => !!port && port.on() && port.ready();
const ofScope = (scope: string) => untrack(() => snippetsOf(scope));

/** Whether a prompt is longer than the hub keeps, where it keeps them. */
export const snippetTooLong = (body: string): boolean => !!port?.on() && new TextEncoder().encode(body.replace(/\r\n?/g, "\n")).length > BODY_MOST;

/** Tells the hub of a snippet changed here, as the change ends. */
function tell(id: string): void {
  if (!port) return;
  mine.add(id);
  unrefuse(id);
  clashed.delete(id);
  // Saved anew: whether the hub took the one before is no news now.
  heard(id, "");
  saves.set(id, (saves.get(id) ?? 0) + 1);
  queueMicrotask(() => settle());
}

/** Whether the hub took the snippet `id` as saved here just now: "" once it did (or there is nothing to wait for, or it was
 *  saved again since), else why not, in plain words. Never answered while there is no line: it is sent once there is. */
export function snippetTaken(id: string): Promise<string> {
  if (!port?.on() || !mine.has(id)) return Promise.resolve("");
  return new Promise((done) => waiting.set(id, [...(waiting.get(id) ?? []), { save: saves.get(id) ?? 0, done }]));
}

/** Tells who waits on `id` what became of it: of that `save` alone, where one is named. */
function heard(id: string, why: string, save?: number): void {
  const all = waiting.get(id) ?? [];
  const told = all.filter((w) => save === undefined || w.save === save);
  const left = all.filter((w) => !told.includes(w));
  if (left.length) waiting.set(id, left);
  else waiting.delete(id);
  for (const w of told) w.done(why);
}

/** Where a snippet the hub refused is said to be: back in its form, or in a toast alone where the modal was closed, writes
 *  another, or shows another place's by now (in its form there, it would be saved as a new one of that place). */
export const backInForm = (saved: { scope: string }, now: { open: boolean; writing: boolean; scope: string }): boolean => now.open && !now.writing && now.scope === saved.scope;

/** Why, where the hub gave no reason to act on, or did not answer: kept on this device alone. */
export const NOT_SYNCED = "Not synced";
/** Why, for one longer than the hub keeps. */
export const TOO_LONG = "Prompt over 16 KB";

/** Why the hub does not take `s` as it stands here: refused, or longer than it keeps; "" for one it has, or is yet to be
 *  sent (no line, on its way). Read in a tracked scope, it follows what the hub answers. */
export function snippetWhyNot(s: Snippet): string {
  refusals();
  if (!port?.on() || (s.hub && !changedHere(s))) return "";
  const no = refused.get(s.id);
  if (no?.is === says(s)) return no.why;
  return snippetTooLong(s.body) ? TOO_LONG : "";
}
export const snippetNotSynced = (s: Snippet): boolean => !!snippetWhyNot(s);

/** Why the hub did not take one, in a few words. */
function whyNot(a: SnippetAnswer): string {
  const reason = a.ok ? "" : (a.reason ?? "");
  if (/answers to|own commands/.test(reason)) return "Slug taken";
  if (/at most \d+ snippets/.test(reason)) return "Snippet limit reached";
  if (/archived/.test(reason)) return "Project archived";
  return NOT_SYNCED;
}

/** The same snippet, given by another device: the same words under the same title or slug. */
const isSame = (row: SnippetRow, s: Snippet): boolean => row.body === s.body && (row.title === s.title || (!!s.slug && row.slug === s.slug));

/** The snippets of one place as they should read: the hub's, with what was changed here and not taken there yet. */
function merged(here: Snippet[], theirs: SnippetRow[]): Snippet[] {
  const by = new Map(theirs.map((row) => [row.id, row]));
  const had = new Set<string>();
  const out: Snippet[] = [];
  const put = (s: Snippet) => {
    if (s.hub) {
      if (had.has(s.hub.id)) return;
      had.add(s.hub.id);
    }
    out.push(s);
  };
  // Those the hub is known to have first, so none of them is matched with another.
  const own: Snippet[] = [];
  for (const s of here) {
    if (!s.hub) continue;
    const row = by.get(s.hub.id);
    const lost = undone.has(s.hub.id);
    // Not in the copy yet: the hub took it after what the copy has come to. Else deleted elsewhere; what was changed here
    // since is a new one, as is one the hub no longer knows it took.
    if (!row) {
      if (!lost && isBehind(s.hub)) put(s);
      else if (lost || changedHere(s)) {
        const { hub: _gone, ...now } = s;
        // Another device may have given the hub back the one it lost.
        if (lost) own.push(now);
        else put(now);
      }
      continue;
    }
    // Come to it, the copy shows what the hub has. An older revision: it is back at a copy of its own from before it took
    // this one, as where it has not come to it (`undone`).
    if (!lost && row.rev < knownRev(s.hub) && isBehind(s.hub)) put(s);
    else {
      const now = asSnippet(row, s.id);
      const later = (lost || row.rev < s.hub.rev || changedHere(s)) && (now.hub!.is === s.hub.is || row.updated_at <= s.updatedAt);
      put(later ? { ...s, hub: now.hub! } : now);
    }
  }
  for (const s of [...own, ...here.filter((x) => !x.hub)]) {
    // The hub has it already (given to it by another device, or by a page that closed before it heard): the same words
    // under the same title or slug. One made here just now is the same only whole: a second one of those words may be meant.
    const fresh = mine.has(s.id) || sending.has(s.id);
    const same = theirs.find((row) => (fresh ? row.body === s.body && row.title === s.title && (row.slug ?? "") === s.slug : isSame(row, s)));
    put(same ? asSnippet(same, s.id) : s);
  }
  for (const row of theirs) if (!had.has(row.id)) put(asSnippet(row));
  const id = (s: Snippet) => s.hub?.id ?? s.id;
  return out.sort((a, b) => a.createdAt - b.createdAt || (id(a) < id(b) ? -1 : 1));
}

/**
 * Of the same snippet two devices gave the hub at once (it refuses a slug twice, not the words), the first it took is
 * kept: the device that gave the other has it go, once its copy shows all the hub took before it. One the copy showed
 * already is no twin: a second of those words was meant.
 */
function settleTwins(rows: SnippetRow[]): void {
  for (const [id, { rev, seen }] of [...given]) {
    if (rev > port!.rev()) continue;
    given.delete(id);
    const own = rows.find((row) => row.id === id);
    // Changed on another device since: another snippet.
    if (!own || own.rev !== rev) continue;
    const scope = snippetScope(own.project);
    const here = ofScope(scope).find((s) => s.hub?.id === id);
    if (!here || changedHere(here)) continue;
    const first = rows.find((row) => row.rev < rev && !seen.has(row.id) && !gaveHere.has(row.id) && snippetScope(row.project) === scope && isSame(row, here));
    if (!first) continue;
    keepMark({ ...mark(), gone: [...mark().gone, id] });
    write(scope, ofScope(scope).filter((s) => s.id === here.id || s.hub?.id !== first.id).map((s) => (s.id === here.id ? asSnippet(first, s.id) : s)));
  }
}

/** Puts the hub's snippets in this device's copy, and sends it what it lacks: what this page changed, and with `left`
 *  what was left unsent (made before the hub kept any, with no line, by a page since closed). */
function settle(left = false): void {
  if (!live()) return;
  const rows = port!.rows();
  const hub = port!.hub();
  owed ||= left;
  if (!rows || !hub) return;
  const all = owed;
  owed = awaits = false;
  for (const [id, rev] of [...acked]) if (rev <= port!.rev()) acked.delete(id);
  if (mark().of !== hub) {
    // Another hub than the one these were alike with, or the first: they are all this device's own, given to it once.
    for (const scope of scopesHere()) {
      const own = ofScope(scope);
      if (own.some((s) => s.hub)) write(scope, own.map(({ hub: _was, ...s }) => s));
    }
    keepMark({ of: hub, gone: [] });
  }
  settleTwins(rows);
  const gone = new Set([...mark().gone, ...removing]);
  const by = new Map<string, SnippetRow[]>();
  for (const row of rows) if (!gone.has(row.id)) by.set(snippetScope(row.project), [...(by.get(snippetScope(row.project)) ?? []), row]);
  const scopes = new Set([...scopesHere(), ...by.keys()]);
  for (const scope of scopes) {
    const here = ofScope(scope);
    const next = merged(here, by.get(scope) ?? []);
    if (JSON.stringify(next) !== JSON.stringify(here)) write(scope, next);
  }
  undone.clear();
  // Out of the copy too: nothing is left to say of it.
  const there = new Set(rows.map((r) => r.id));
  for (const id of [...removing]) if (!there.has(id) && !isBehind({ id }) && !mark().gone.includes(id)) removing.delete(id);
  for (const id of mark().gone) if (!removing.has(id)) (there.has(id) || isBehind({ id }) ? remove(id) : keepMark({ ...mark(), gone: mark().gone.filter((g) => g !== id) }));
  const ids = new Set([...scopes].flatMap((scope) => ofScope(scope).map((s) => s.id)));
  // Deleted since, or one with the hub's own: nothing of it is left to send.
  for (const id of [...mine]) if (!ids.has(id)) (mine.delete(id), heard(id, ""));
  let wait = 0;
  for (const scope of scopes)
    for (const s of ofScope(scope)) {
      // Dated ahead of now (the clock set back), it was left as much as one from long ago.
      const age = Math.abs(Date.now() - s.updatedAt);
      if (mine.has(s.id) || clashed.has(s.id) || (all && port!.leads() && age > LEFT_MS)) save(scope, s);
      else if (all && port!.leads() && (!s.hub || changedHere(s))) wait = Math.max(wait, LEFT_MS - age + 1);
    }
  if (wait) lookAgain(wait);
}

/** Looks again at what was left unsent, once all of it was. */
function lookAgain(ms: number): void {
  if (leftTimer) clearTimeout(leftTimer);
  leftTimer = setTimeout(() => ((leftTimer = null), settle(true)), ms);
}

function remove(id: string): void {
  removing.add(id);
  const forget = () => keepMark({ ...mark(), gone: mark().gone.filter((g) => g !== id) });
  void port!.send("snippet.remove", { id }).then(
    (a) => {
      forget();
      if (a.ok) acked.set(id, Math.max(acked.get(id) ?? 0, a.rev));
      // Refused, and not for being gone already: it is still the hub's, and comes back.
      if (!a.ok) removing.delete(id);
      settle();
    },
    () => void removing.delete(id),
  );
}

/**
 * Whether what has the slug of `s` on the hub is not to let it go: changed here to what the hub does not take (too long,
 * refused), or waiting itself, by way of others or not, for the slug `s` has there (two that changed slugs). What is not
 * here is deleted here, or on its way.
 */
function slugStays(scope: string, s: Snippet): boolean {
  const seen = new Set<string>();
  for (let at = s; !seen.has(at.id); ) {
    seen.add(at.id);
    const { slug, hub } = at;
    const row = slug ? port!.rows()?.find((r) => r.slug === slug && r.id !== hub?.id && snippetScope(r.project) === scope) : undefined;
    const by = row && ofScope(scope).find((x) => x.hub?.id === row.id);
    if (!by) return false;
    if (snippetTooLong(by.body) || refused.get(by.id)?.is === says(by)) return true;
    if (!clashed.has(by.id)) return false;
    at = by;
  }
  return true;
}

/** Sends one snippet, new to the hub or changed. */
function save(scope: string, s: Snippet): void {
  if (sending.has(s.id)) return;
  const nth = saves.get(s.id);
  const drop = (why: string) => (mine.delete(s.id), clashed.delete(s.id), heard(s.id, why));
  if (s.hub && !changedHere(s)) return drop("");
  const no = refused.get(s.id);
  if (no?.is === says(s)) return drop(no.why);
  // From before the hub kept any, longer than it does: this device's alone.
  if (snippetTooLong(s.body)) return drop(TOO_LONG);
  let now = s;
  const clash = clashed.get(s.id);
  // One the member just saved has its slug from the form, and the member waits to hear of it.
  if (!s.hub || clash || !mine.has(s.id)) {
    // Its slug one of its own among the hub's, a snippet deleted here that it still has apart.
    const others = ofScope(scope).filter((x) => x.id !== s.id).map((x) => x.slug);
    const slug = uniqueSlug(s.slug, clash && slugStays(scope, s) ? [...others, s.slug] : others);
    // The one that has it there is not in the copy yet: it may be this very one, given by another device.
    if (clash?.slug === slug && port!.rev() <= clash.rev) return;
    if (slug !== s.slug) {
      now = { ...s, slug };
      write(scope, ofScope(scope).map((x) => (x.id === s.id ? now : x)));
    }
  }
  const seen = new Set(port!.rows()?.map((row) => row.id));
  mine.delete(s.id);
  clashed.delete(s.id);
  sending.add(s.id);
  const args = { ...(now.hub ? { id: now.hub.id } : scope === "home" ? {} : { project: scope }), title: now.title, slug: now.slug, body: now.body };
  const is = says(now);
  void port!
    .send("snippet.save", args)
    .catch((): SnippetAnswer => ({ ok: false }))
    .then((a) => {
      sending.delete(s.id);
      if (!port) return;
      if (!a.ok) {
        const why = whyNot(a);
        // Nobody waits to choose another: left by another page, or this device's from before the hub kept any.
        if (why === "Slug taken" && !mine.has(s.id) && !waiting.has(s.id)) {
          clashed.set(s.id, { slug: now.slug, rev: port.rev() });
          // A command's of the hub's is no snippet's to wait for: another at once.
          const here = ofScope(scope);
          if (/own commands/.test(a.reason ?? "")) write(scope, here.map((x) => (x.id === s.id ? { ...x, slug: uniqueSlug(x.slug, here.map((y) => y.slug)) } : x)));
          return settle();
        }
        refuse(s.id, { is, why });
        heard(s.id, why, nth);
        return settle();
      }
      unrefuse(s.id);
      const made = (a.output as { row?: { id?: unknown } } | null | undefined)?.row?.id;
      const id = now.hub?.id ?? (typeof made === "string" ? made : "");
      if (id) {
        const skipped = (a.output as { kind?: unknown } | null | undefined)?.kind === "skipped";
        const rev = skipped ? (now.hub?.rev ?? 0) : a.rev;
        if (!skipped) acked.set(id, a.rev);
        if (!now.hub) {
          gaveHere.add(id);
          given.set(id, { rev: a.rev, seen });
        }
        // Changed again meanwhile, it is sent again; deleted meanwhile, it goes there too.
        const all = ofScope(scope);
        if (all.some((x) => x.id === s.id)) write(scope, all.filter((x) => x.id === s.id || x.hub?.id !== id).map((x) => (x.id === s.id ? { ...x, hub: { id, is, rev } } : x)));
        else if (!now.hub) keepMark({ ...mark(), gone: [...mark().gone, id] });
      }
      heard(s.id, "", nth);
      settle();
    });
}

/** The hub's snippets changed in this device's copy. */
export const snippetRowsChanged = (): void => settle();

/** The line opened: the catch-up that follows is of the hub as it is now, which has all it ever took before, unless it is
 *  back at an older copy of its own (`undone`). What it answered until now is no longer waited for. */
export function snippetsLineOpened(): void {
  acked.clear();
}

/** The copy came on, its rows told (`SnippetPort.rev`): looked at again only where something waits for that. */
export function snippetsCameOn(): void {
  if (awaits || clashed.size || given.size) settle();
}

/** The copy caught up: it says all there is now, and what was left unsent goes. */
export function snippetsCaughtUp(): void {
  if (!live()) return;
  undone.clear();
  const rev = port!.rev();
  for (const scope of scopesHere()) for (const { hub } of ofScope(scope)) if (hub && hub.rev > rev && !((acked.get(hub.id) ?? 0) > rev)) undone.add(hub.id);
  snippetsLeft();
}

/** What was left unsent goes: the copy caught up, or the tab that was to send it closed. */
export function snippetsLeft(): void {
  if (!live()) return;
  // Whichever had a slug was let go of meanwhile where it is not in the copy now: nothing is left to wait for.
  clashed.clear();
  settle(true);
}

/** Gives this the hub to keep snippets on; null, none any more (this device signed out): what is here is left alone. */
export function syncSnippetsWith(to: SnippetPort | null): void {
  port = to;
  refusalsMoved();
  if (to) return;
  for (const id of [...waiting.keys()]) heard(id, "");
  for (const held of [mine, saves, sending, refused, clashed, given, gaveHere, removing, acked, undone]) held.clear();
  owed = awaits = false;
  if (leftTimer) clearTimeout(leftTimer);
  leftTimer = null;
}

/** Every scope's snippets thrown away (this device signed out): this device's copies alone, the hub is told nothing. */
export function clearAllSnippets(): void {
  syncSnippetsWith(null);
  pageMark = null;
  try {
    local()?.removeItem(MARK);
  } catch {
    /* storage refused */
  }
  const l = local();
  const names: string[] = [];
  try {
    for (let i = 0; l && i < l.length; i++) {
      const k = l.key(i);
      if (k?.startsWith(PREFIX)) names.push(k);
    }
  } catch {
    /* storage refused */
  }
  for (const name of new Set([...names, ...held.keys()])) write(name.slice(PREFIX.length), []);
}
