// Finding one item among hundreds (VUX-1), the same way wherever the vault is looked through: Settings' table, the ask
// that picks from it, the composer's `/vault`. Pure: no page, no store.
//
// - `vaultIndex` is worked out once per read of the vault: each item's words and the title it sorts by, in title order.
//   A key typed then only walks it: nothing is sorted, formatted or lower-cased again.
// - `nearest` orders what a search left: called by the words typed, then holding them, then only known by them.
// - `suggest` says which items an ask most likely means, from what the ask says of itself. It only orders: nothing is ever
//   picked for the member but the very name asked for.

import { entryHosts, entrySearchText, entryTitle } from "@pill/sync/vault";
import type { VaultEntry } from "@pill/sync/vault";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

/** One collator for every list of the vault: case and accents aside, `Client 9` before `Client 10`. */
const words = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export const compareWords = (a: string, b: string): number => words.compare(a, b);

export interface Indexed {
  e: VaultEntry;
  /** Everything it is found by, in lower case. */
  text: string;
  /** What it is called, in lower case. */
  title: string;
}

/** The vault in the order a person looks through it, each item with the words it is found by. */
export function vaultIndex(entries: readonly VaultEntry[]): Indexed[] {
  return entries
    .map((e) => ({ e, title: entryTitle(e).toLowerCase(), text: entrySearchText(e) }))
    .sort((a, b) => words.compare(a.title, b.title) || (a.e.name < b.e.name ? -1 : 1));
}

const typedWords = (typed: string): string[] => typed.toLowerCase().trim().split(/\s+/).filter(Boolean);

/** The items that hold every word typed, in any order; all of them with nothing typed. In the index's own order. */
export function holding<T extends Indexed>(index: readonly T[], typed: string): T[] {
  const all = typedWords(typed);
  return all.length ? index.filter((x) => all.every((w) => x.text.includes(w))) : [...index];
}

const WORD = /[^\p{L}\p{N}]+/u;
/** What a search found, nearest first: called by the words typed, then a word of its name, then its name, then the rest. */
export function nearest(index: readonly Indexed[], typed: string): VaultEntry[] {
  const q = typed.trim().toLowerCase();
  const found = holding(index, typed);
  if (!q) return found.map((x) => x.e);
  const tiers: VaultEntry[][] = [[], [], [], []];
  for (const { e, title } of found) {
    const at = title.startsWith(q) ? 0 : title.split(WORD).some((w) => w.startsWith(q)) ? 1 : title.includes(q) || e.name.toLowerCase().includes(q) ? 2 : 3;
    tiers[at]!.push(e);
  }
  return tiers.flat();
}

// ---- What an ask most likely means ----

export interface Suggested {
  e: VaultEntry;
  /** Why it is offered first, where its own name does not say so: the one word it shares with the ask (never the ask's own
   *  words whole, which an agent wrote), or that it is the one asked for. */
  why: string;
}
/** What an ask says of the secret it wants. */
export interface Wanted {
  name: string;
  service: string;
  setup: { host: string } | null;
}

/** Words a secret's name is made of whatever it is for: they say nothing of which one is meant. */
const COMMON = new Set(["api", "key", "keys", "token", "secret", "login", "password", "pass", "auth", "access", "the", "for", "and", "url", "code", "value", "card", "app", "bot", "prod", "production", "www", "com", "dashboard", "console", "account", "my"]);
const telling = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !COMMON.has(w));

/** The few items the ask most likely means, likeliest first: the very name asked for, then its service's, then its words'. */
export function suggest(entries: readonly VaultEntry[], ask: Wanted, most = 3): Suggested[] {
  const service = [...telling(ask.service), ...(ask.setup ? telling(ask.setup.host) : [])];
  const named = telling(ask.name);
  const wants = /LOGIN|PASSWORD/i.test(ask.name) ? "password" : /CARD/i.test(ask.name) ? "card" : /KEY|TOKEN|SECRET/i.test(ask.name) ? "key" : "";
  const out: Array<Suggested & { score: number }> = [];
  for (const e of entries) {
    if (e.name === ask.name) {
      out.push({ e, why: t("settingsInline.vaultFind.asked"), score: 1000 });
      continue;
    }
    const own = new Set([...telling(e.name), ...telling(entryTitle(e)), ...entryHosts(e).flatMap(telling)]);
    const hit = service.find((w) => own.has(w));
    const shared = named.filter((w) => own.has(w));
    if (!hit && !shared.length) continue;
    const family = e.kind === "api_key" || e.kind === "generic" ? "key" : e.kind;
    const word = hit ?? shared[0]!;
    out.push({ e, why: word[0]!.toUpperCase() + word.slice(1), score: (hit ? 40 : 0) + shared.length * 12 + (wants && wants === family ? 20 : 0) + (e.kind === "api_key" ? 2 : 0) });
  }
  return out
    .sort((a, b) => b.score - a.score || words.compare(entryTitle(a.e), entryTitle(b.e)))
    .slice(0, most)
    .map(({ e, why }) => ({ e, why: entryTitle(e).toLowerCase().includes(why.toLowerCase()) ? "" : why }));
}
