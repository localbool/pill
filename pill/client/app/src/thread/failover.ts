// A failover chain said short: cloud sandbox providers tried in order (`Home Sandbox → Lab → boat.dev`) as the first
// one's name and how many stand behind it (`Home Sandbox`, `+2 failovers`), the whole order kept beside it. The hub
// says the order in the target's label; nothing more is asked of it. Pure but for its one word, so the unit tests read it
// with no page.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";
import { bracketed } from "../i18n/join";

export interface FailoverChain {
  /** The one tried first. */
  primary: string;
  /** The ones after it, in order. */
  failovers: string[];
  /** How many stand behind the first: 1 or more. */
  count: number;
  /** The whole order (`A → B → C`): a tooltip's and an accessible name's words. */
  full: string;
}

const ARROW = " → ";

/** The names of providers tried in order as a chain; null with fewer than two, which is no chain. */
export function failoverChain(names: readonly string[]): FailoverChain | null {
  const said = names.map((n) => n.trim()).filter(Boolean);
  if (said.length < 2) return null;
  const [primary, ...failovers] = said as [string, ...string[]];
  return { primary, failovers, count: failovers.length, full: said.join(ARROW) };
}

/** How many providers `target` names, when it is a pool tried in order: `any` for `sandbox:auto`; 0 for any other. */
function poolOf(target: string | null | undefined): number | "any" {
  const t = (target ?? "").trim();
  if (!t.startsWith("sandbox:")) return 0;
  const rest = t.slice(8).trim();
  if (rest === "auto") return "any";
  const named = rest.split(",").filter((x) => x.trim()).length;
  return named >= 2 ? named : 0;
}

/** The names `order` (`A → B → C`) is made of, each one of `known` and in their order; null when they do not make it up. */
function namesIn(order: string, known: readonly string[]): string[] | null {
  for (const [i, name] of known.entries()) {
    if (order === name) return [name];
    if (!order.startsWith(name + ARROW)) continue;
    const rest = namesIn(order.slice(name.length + ARROW.length), known.slice(i + 1));
    if (rest) return [name, ...rest];
  }
  return null;
}

/**
 * `label` as a chain, only when `target` is one: `sandbox:auto`, or a list of two or more providers. A machine or one
 * provider with an arrow in its own name is never split, nor a list whose label does not say as many names as it has.
 * `known`: the providers' own names, in the hub's order. With an arrow in one of them the label is read by those names,
 * never split at that arrow; a label they do not make up is no chain, and is said whole.
 * Reads the hub's order (`A → B`) and an older hub's sentence (`In order: A, then B`).
 */
export function parseFailoverChain(target: string | null | undefined, label: string, known: readonly string[] = []): FailoverChain | null {
  const pool = poolOf(target);
  if (!pool) return null;
  const sentence = /^In order: (.+)$/.exec(label);
  const order = sentence ? sentence[1]!.split(", then ").join(ARROW) : label;
  const chain = failoverChain((known.some((n) => n.includes(ARROW)) ? namesIn(order, known) : order.split(ARROW)) ?? []);
  return chain && (pool === "any" || chain.count + 1 === pool) ? chain : null;
}

/**
 * `target` as a chain, by its label among the targets `offered` with it (`allTargets`); null when it is not offered.
 * The hub offers each provider on its own too, in the order it joins their names, so those are the names it is read by.
 */
export function offeredChain(offered: readonly { target: string; label: string }[], target: string | null | undefined): FailoverChain | null {
  const label = offered.find((t) => t.target === target)?.label;
  return label ? parseFailoverChain(target, label, offered.filter((t) => t.target !== target && t.target.startsWith("sandbox:")).map((t) => t.label)) : null;
}

/** `failover` or `failovers`. */
export const failoverNoun = (count: number): string => t(count === 1 ? "composer.place.failover" : "composer.place.failovers");

/** The count short, where there is no room for the word: `+3`. */
export const failoverCount = (count: number): string => `+${count}`;

/** The count with its word: `+1 failover`, `+3 failovers`. */
export const failoverWords = (count: number): string => `${failoverCount(count)} ${failoverNoun(count)}`;

/**
 * A chain as one line of plain text, for a native select's option: `Home Sandbox (+3 failovers)`; `short`, where the
 * select is too narrow for the word: `Home Sandbox (+3)`.
 */
export const failoverSaid = (chain: FailoverChain, short = false): string => bracketed(chain.primary, short ? failoverCount(chain.count) : failoverWords(chain.count));
