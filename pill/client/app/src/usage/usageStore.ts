// The usage dashboard as the screen draws it: asked of the hub for a range and a grouping, kept, and followed by live
// ticks (`@pill/sync` `UsageFollower`) until the view can no longer follow them, when it is asked again, at most once a
// throttle window however often ticks come. The reply answers everything the page draws: `group_by` splits only the
// series over time, and the breakdown of every group comes with it (UNIFIED_SPEC 7.13, "Its wire"). So a change of
// "Group by" asks once, and the chart and the breakdown change together from that one reply. A reply per range and
// grouping is kept, so switching back draws at once. Leaving the screen tells the hub to stop sending ticks.

import { UsageFollower } from "@pill/sync";
import type { UsageGroup, UsageRangeName, UsageView } from "@pill/sync";
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";
import { link, status, the } from "../sync";

export interface UsageState {
  view: Accessor<UsageView | null>;
  /** When the shown view was last read or followed (ms), for the offline line. */
  updated: Accessor<number>;
  /** A tick was applied in the last moment: the figure flashes. */
  ticked: Accessor<number>;
  /** The hub answers: the view is live. */
  live: Accessor<boolean>;
  /**
   * A new range or grouping was asked for and its reply has not come: the view on show is still the last one (its own
   * `range.name` and `groupBy` say which), so the page and its controls stay where they are while it waits.
   */
  pending: Accessor<boolean>;
  /** The last read failed (its reason is never drawn: ruling 30). */
  failed: Accessor<boolean>;
  /** Ask again, after a failure. */
  retry: () => void;
}

const kept = new Map<string, { view: UsageView; at: number }>();
/** The key a reply is kept under: its range and its grouping. */
export const keptKey = (range: string, group: string) => `${range}|${group}`;

/** Each open dashboard's way to ask the hub again. */
const readers = new Set<() => void>();

/** A plan or a price changed: what the ticks do not carry. Every open dashboard is asked again. */
export function readUsageAgain(): void {
  kept.clear();
  for (const read of readers) read();
}

/** Asks for the dashboard of `range` split by `group`, again when the line comes back, and follows its ticks. */
export function useUsage(range: Accessor<UsageRangeName>, group: Accessor<UsageGroup> = () => "model"): UsageState {
  const [view, setView] = createSignal<UsageView | null>(null, { ownedWrite: true });
  const [updated, setUpdated] = createSignal(0, { ownedWrite: true });
  const [ticked, setTicked] = createSignal(0, { ownedWrite: true });
  const [failed, setFailed] = createSignal(false, { ownedWrite: true });
  const [pending, setPending] = createSignal(false, { ownedWrite: true });
  /** What is on show, as last set: kept while a new range or grouping is read. */
  let showing: UsageView | null = null;
  const put = (v: UsageView | null) => {
    showing = v;
    setView(() => v);
  };
  const live = () => status()?.line === "open" && view() !== null;

  const follower = new UsageFollower({
    // One read answers the chart (split by the grouping) and the breakdown (every group) alike.
    ask: () => the().usageDashboard({ range: range(), group_by: group(), live: true }),
    show: (v, why) => {
      const now = Date.now();
      // Kept under the reply's own range and grouping (a reply that came late is dropped by the follower).
      kept.set(keptKey(v.range.name, v.groupBy), { view: v, at: now });
      put(v);
      setUpdated(now);
      setPending(false);
      if (why === "read") setFailed(false);
      else setTicked(now);
    },
    failed: () => {
      setFailed(true);
      setPending(false);
    },
  });

  createEffect(
    () => [range(), group(), link()] as const,
    ([r, g]) => {
      const held = kept.get(keptKey(r, g));
      // The follower follows only the view of what was asked; with none kept, it waits for the read. The page keeps
      // the last view on show meanwhile, so nothing it draws (the controls with the focus among them) goes away.
      follower.hold(held?.view ?? null);
      if (held) {
        put(follower.view);
        setUpdated(held.at);
        setPending(false);
      } else setPending(showing !== null);
      follower.read();
    },
  );

  const off = the().onUsageTick((tick) => follower.tick(tick));
  const again = () => follower.read();
  readers.add(again);
  // Rolling windows move on: read again on the hour.
  const hourly = setInterval(() => follower.read(), 60 * 60 * 1000);
  onCleanup(() => {
    off();
    readers.delete(again);
    clearInterval(hourly);
    follower.stop();
    // No more ticks for this line: the cheapest window, asked not live.
    void the()
      .usageDashboard({ range: "24h", group_by: "model", live: false })
      .catch(() => undefined);
  });
  return {
    view,
    updated,
    ticked,
    live,
    pending,
    failed,
    retry: () => {
      setFailed(false);
      follower.read();
    },
  };
}
