// How outcome priority works, where the outcomes are listed (the sidebar's
// Outcomes, a project's page): an info button whose popover says the order
// is the priority, and a dialog that shows it with a small working list.
//
// What it shows is what the hub does (`outcome.reorder`): agents that free up
// go to the highest outcome with tasks waiting until it has none left, then
// the next. Nothing running is ever stopped, so the demo shares out freed
// agents; it never moves busy ones.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Dialog, DialogContent } from "@ui-sdk/solid/dialog";
import { Help, uid } from "../settings/Tip";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { phone } from "../route";
import { Ic } from "../ui";

const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
/** Where the focus goes back to when the dialog closes: the info button it was opened from. */
let back: HTMLElement | null = null;

/** Opens How priority works; `from`, the control the focus returns to. */
export function openPriority(from?: HTMLElement | null): void {
  back = from ?? null;
  setOpen(true);
}

/** The info tip beside an Outcomes heading (the app's one info tip), with the way to the longer how-to. */
export function PriorityInfo(): JSX.Element {
  const id = uid("pri");
  return (
    <Help id={id} label="Outcome priority" class={["pri-i", "pri-pop"]}>
      <span>Changing the order of your outcomes changes their priority. </span>
      {/* The tip closes first (its own button toggles it), then the dialog opens; focus goes back to this tip's own
          button when it closes (the sidebar and a project page each have one). */}
      <button
        type="button"
        class="lk"
        aria-haspopup="dialog"
        onClick={(e) => {
          const tip = document.querySelector<HTMLElement>(`[aria-describedby="${id}"]`);
          if (tip?.hasAttribute("data-open")) tip.click();
          openPriority(tip ?? (e.currentTarget as HTMLElement));
        }}
      >
        Learn more
      </button>
    </Help>
  );
}

/** Three outcomes, in priority order: the agents each has working now and the tasks it has waiting. */
const SAMPLE = [
  { id: "a", title: "Checkout works on phones", working: 7, waiting: 5 },
  { id: "b", title: "Weekly report by email", working: 2, waiting: 3 },
  { id: "c", title: "Dark mode", working: 0, waiting: 2 },
];

const FREED = ["2", "5", "8", "10"] as const;

/**
 * Where `free` agents go, by `order`: the first outcome takes as many as it has tasks waiting, then the next, and
 * so on. What the hub does (`outcome.reorder`): nothing lower gets an agent while anything higher has work waiting.
 */
export function shareFreed(order: string[], free: number, waitingOf: (id: string) => number): Map<string, number> {
  const out = new Map<string, number>();
  let left = free;
  for (const id of order) {
    const take = Math.min(left, waitingOf(id));
    out.set(id, take);
    left -= take;
  }
  return out;
}


/** The working list: three outcomes with work waiting, how many agents free up, and where each one goes. */
export function PriorityDemo(): JSX.Element {
  const [order, setOrder] = createSignal(SAMPLE.map((s) => s.id));
  const [free, setFree] = createSignal(2);
  const [said, setSaid] = createSignal("");
  const at = (id: string) => order().indexOf(id);
  const of = (id: string) => SAMPLE.find((s) => s.id === id)!;
  const shares = createMemo(() => shareFreed(order(), free(), (id) => of(id).waiting));
  const takes = (id: string) => shares().get(id) ?? 0;
  // Outcomes that get an agent sit above the line; the rest wait under it.
  const room = createMemo(() => order().filter((id) => takes(id) > 0).length);
  /**
   * In words, where the freed agents went: what a screen reader hears, and the line under the list. Worked out from
   * the order and count given, not the signals, so it is right in the same handler that sets them.
   */
  const story = (o: string[] = order(), n: number = free()) => {
    const share = shareFreed(o, n, (id) => of(id).waiting);
    const got = o.filter((id) => (share.get(id) ?? 0) > 0);
    if (!got.length) return "";
    if (got.length === 1) return `#1 takes ${n === 1 ? "it" : n === 2 ? "both" : `all ${n}`}. ${o.length === 2 ? "The other gets" : "The others get"} none while #1 has tasks waiting.`;
    return got.map((id) => `#${o.indexOf(id) + 1} takes ${share.get(id)}`).join(", then ") + ".";
  };
  const move = (id: string, by: -1 | 1) => {
    const o = [...order()];
    const i = o.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    setOrder(o);
    setSaid(`${of(id).title} is #${j + 1}. ${story(o)}`);
    // The button pressed may now be disabled at the end of the list: keep the focus on this row.
    queueMicrotask(() => {
      const row = document.querySelector<HTMLElement>(`.pri-st li[data-id="${id}"]`);
      const want = row?.querySelector<HTMLButtonElement>(by < 0 ? ".pri-up" : ".pri-dn");
      const other = row?.querySelector<HTMLButtonElement>(by < 0 ? ".pri-dn" : ".pri-up");
      (want && !want.disabled ? want : other)?.focus();
    });
  };
  const waiting = createMemo(() => order().length - room());
  return (
    <div class="pri-demo" style={{ "--room": String(room()), "--rows": String(order().length) }}>
      <div class="pri-room">
        <span id="pri-room-l">Agents free up</span>
        <SegmentedControl
          class="seg"
          aria-labelledby="pri-room-l"
          value={String(free())}
          onValueChange={(v: string | null) => {
            if (!v) return;
            setFree(Number(v));
            setSaid(story(order(), Number(v)));
          }}
        >
          <For each={FREED}>{(n) => <SegmentedControlItem value={n}>{n}</SegmentedControlItem>}</For>
        </SegmentedControl>
      </div>
      {/* Rows keep their place in the page so a move slides rather than jumps; each says its place (posinset). */}
      <ul class="pri-st" aria-label="Sample outcomes, in priority order">
        <For each={SAMPLE}>
          {(s) => (
            <li
              data-id={s.id}
              data-state={takes(s.id) > 0 ? "next" : "wait"}
              aria-posinset={at(s.id) + 1}
              aria-setsize={SAMPLE.length}
              style={{ "--i": String(at(s.id)), "--past": takes(s.id) > 0 ? "0" : "1" }}
            >
              <span class="pri-n num">#{at(s.id) + 1}</span>
              <span class="pri-t">{s.title}</span>
              <span class="pri-c num">
                {s.working} working, {s.waiting} waiting
              </span>
              <span class="pri-s num">
                <Ic i={takes(s.id) > 0 ? "i-go" : "i-clock"} class="ic s" />
                {takes(s.id) > 0 ? `Takes ${takes(s.id)}` : "Gets none"}
              </span>
              <span class="pri-mv">
                <button type="button" class="ib pri-up" data-tip="Move up" aria-label={`Move ${s.title} up`} disabled={at(s.id) === 0} onClick={() => move(s.id, -1)}>
                  <Ic i="i-upc" class="ic s" />
                </button>
                <button type="button" class="ib pri-dn" data-tip="Move down" aria-label={`Move ${s.title} down`} disabled={at(s.id) === order().length - 1} onClick={() => move(s.id, 1)}>
                  <Ic i="i-down" class="ic s" />
                </button>
              </span>
            </li>
          )}
        </For>
        <li class="pri-cut" aria-hidden="true" data-on={waiting() > 0 ? "true" : "false"}>
          <span>Waits until everything above has its agents</span>
        </li>
      </ul>
      <p class="pri-said" aria-hidden="true">
        {story()}
      </p>
      <p class="sr" role="status" aria-live="polite">
        {said()}
      </p>
    </div>
  );
}

/** How priority works: the dialog, opened from the popover's link. Mounted once, in the app's frame. */
export function PriorityDialog(): JSX.Element {
  // The content leaves the page as soon as it closes, so the focus is put back here rather than by the dialog.
  const close = () => {
    setOpen(false);
    const to = back;
    requestAnimationFrame(() => to?.isConnected && to.focus());
  };
  return (
    <Dialog open={isOpen()} onOpenChange={(o: boolean) => (o ? setOpen(true) : close())}>
      <Show when={isOpen()}>
        <div
          class={{ dlw: true, prw: true, phw: phone() }}
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <DialogContent class="dp prd" inline tabindex="-1" initialFocus="content" finalFocus={() => back} aria-labelledby="pr-t" aria-describedby="pr-d">
            <header class="nph">
              <h1 id="pr-t">How priority works</h1>
              <button type="button" class="ib" aria-label="Close" onClick={close}>
                <Ic i="i-x" />
              </button>
            </header>
            <p class="pri-lede" id="pr-d">
              Their order is the priority. An agent that frees up goes to the highest outcome with tasks waiting, and
              stays there until none are left.
            </p>
            <PriorityDemo />
            <ul class="pri-beats">
              <li>
                <b>Higher fills first.</b> #1 has 7 agents working and 5 tasks waiting, so the next 5 agents that free
                up all go to #1. #2 gets one only after that.
              </li>
              <li>
                <b>Nothing is stopped.</b> Work already running keeps its agent.
              </li>
              <li>
                <b>Reorder any time.</b> Waiting work follows the new order.
              </li>
            </ul>
          </DialogContent>
        </div>
      </Show>
    </Dialog>
  );
}
