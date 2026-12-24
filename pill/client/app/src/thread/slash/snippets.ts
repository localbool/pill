// Prompt snippets (waves/active #45451): words the member saves once and puts in again from the composer's `/` list, a
// set for each project and one for Home. Kept on this device (`pill:snippets:<project>` or `pill:snippets:home`), read
// as signals so every list follows a change, and from another tab as soon as it writes. Storage that refuses (a
// private window, a full disk) keeps them on this page only.

import { createSignal, runWithOwner, type Accessor, type Setter } from "solid-js";
import { RESERVED_SLUGS } from "./registry";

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
  return { id: o.id, title, slug: typeof o.slug === "string" ? normalizeSlug(o.slug) : "", body: o.body, createdAt: at, updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : at };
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
    if (e.key === null) {
      held.clear();
      for (const name of versions.keys()) bump(name);
      return;
    }
    if (!e.key.startsWith(PREFIX)) return;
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
  return `${n} ${n === 1 ? "line" : "lines"}`;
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
  const saved: Snippet = { id: was?.id ?? snippetId(), title, slug, body, createdAt: was?.createdAt ?? now, updatedAt: now };
  write(scope, was ? all.map((s) => (s.id === was.id ? saved : s)) : [...all, saved]);
  return saved;
}

/** Takes a snippet off; it and where it stood, for an Undo. */
export function deleteSnippet(scope: string, id: string): { snippet: Snippet; at: number } | null {
  const all = snippetsOf(scope);
  const at = all.findIndex((s) => s.id === id);
  if (at < 0) return null;
  write(scope, all.filter((s) => s.id !== id));
  return { snippet: all[at]!, at };
}

/** Puts a snippet taken off back where it stood; its slug made its own again if another took it meanwhile. */
export function restoreSnippet(scope: string, snippet: Snippet, at: number): void {
  const all = snippetsOf(scope);
  if (all.some((s) => s.id === snippet.id)) return;
  const slug = uniqueSlug(snippet.slug, all.map((s) => s.slug));
  const next = [...all];
  next.splice(Math.max(0, Math.min(at, next.length)), 0, { ...snippet, slug });
  write(scope, next);
}

/** The snippets `query` finds (in a title, a slug or the words), as they are kept. */
export function searchSnippets(list: readonly Snippet[], query: string): Snippet[] {
  const q = query.trim().toLowerCase().replace(/^\/+/, "");
  if (!q) return [...list];
  return list.filter((s) => s.title.toLowerCase().includes(q) || s.slug.includes(q) || s.body.toLowerCase().includes(q));
}

/** Every scope's snippets thrown away (this device signed out). */
export function clearAllSnippets(): void {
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
