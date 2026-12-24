// A failover chain said short: cloud sandbox providers tried in order (`Home Sandbox → Lab → boat.dev`) as the first
// one's name and how many stand behind it (`Home Sandbox`, `+2 failovers`), the whole order kept beside it. The hub
// says the order in the target's label; nothing more is asked of it. No imports, so the unit tests read it with no page.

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

/**
 * `label` as a chain, only when `target` is one: `sandbox:auto`, or a list of two or more providers. A machine or one
 * provider with an arrow in its own name is never split, nor a list whose label does not say as many names as it has.
 * Reads the hub's order (`A → B`) and an older hub's sentence (`In order: A, then B`).
 */
export function parseFailoverChain(target: string | null | undefined, label: string): FailoverChain | null {
  const pool = poolOf(target);
  if (!pool) return null;
  const sentence = /^In order: (.+)$/.exec(label);
  const chain = failoverChain(sentence ? sentence[1]!.split(", then ") : label.split(ARROW));
  return chain && (pool === "any" || chain.count + 1 === pool) ? chain : null;
}

/** `failover` or `failovers`. */
export const failoverNoun = (count: number): string => (count === 1 ? "failover" : "failovers");

/** The count short, where there is no room for the word: `+3`. */
export const failoverCount = (count: number): string => `+${count}`;

/** The count with its word: `+1 failover`, `+3 failovers`. */
export const failoverWords = (count: number): string => `${failoverCount(count)} ${failoverNoun(count)}`;

/**
 * A chain as one line of plain text, for a native select's option: `Home Sandbox (+3 failovers)`; `short`, where the
 * select is too narrow for the word: `Home Sandbox (+3)`.
 */
export const failoverSaid = (chain: FailoverChain, short = false): string => `${chain.primary} (${short ? failoverCount(chain.count) : failoverWords(chain.count)})`;
