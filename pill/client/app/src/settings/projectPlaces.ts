// A project's places as one list (Places for <project>): the workspace's machines (each paired machine has its
// place, linked by its node), in the order the project tries them, each on or off, and its Isolated
// VMs, cloud sandboxes and any paired machine a record has no place for yet, one of which tasks may be sent to.
// Pure, so the tests import it.

import type { FailoverChain } from "../thread/failover";

/** Local: the hub's own machine; Machine: any other. */
export type Badge = "Local" | "Machine" | "Isolated VM" | "Cloud sandbox";

export interface PlaceLine {
  /** A place's id (`plc_…`), or a target (`vm:…`, `sandbox:…`). */
  key: string;
  /** Its whole name: for providers tried in order, the order (`A → B → C`), as its controls are named. */
  name: string;
  /** That order in its parts, when it is one: the row says the first and how many stand behind it. */
  chain?: FailoverChain | null;
  badge: Badge;
  on: boolean;
  /** Up, or the words for why not. */
  up: boolean;
  /** Whether the line moves up and down (machines; a VM or sandbox is chosen, not ordered). */
  ordered: boolean;
}

export interface Kept {
  place: string;
  on: boolean;
}

/** A list's places as the record keeps them: the ones it names, in order, then the rest of the workspace's. */
export function placesList(have: Kept[], all: string[]): Kept[] {
  const out = have.filter((h) => all.includes(h.place));
  // With none on, every place serves (the record's rule), so the workspace's places show on.
  const any = !out.some((h) => h.on);
  for (const p of all) if (!out.some((h) => h.place === p)) out.push({ place: p, on: any });
  // All of them switched off reads the same as none named: every place serves, so every place shows on.
  return out.some((h) => h.on) ? out : out.map((h) => ({ ...h, on: true }));
}

/**
 * Whether the place `key` is the last one on in the project's list. Switching it off would leave the list with none
 * on, which the hub reads as every place.
 */
export function lastOn(order: Kept[], key: string): boolean {
  return !order.some((x) => x.place !== key && x.on);
}

/** The list with the item at `from` moved one step up (`-1`) or down (`1`). */
export function moved<T>(list: T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

/**
 * The paired machines (`node:…` targets) no place links to by its node yet: chosen as a target, like an Isolated VM,
 * until the hub gives them their place. A machine with its place is in the ordered list already.
 */
export function unplacedNodes<T extends { target: string; kind: string }>(targets: T[], placeNodes: string[]): T[] {
  const linked = new Set(placeNodes.filter(Boolean));
  return targets.filter((t) => t.kind === "node" && !linked.has(t.target.slice("node:".length)));
}
