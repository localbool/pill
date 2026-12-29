// One lineage row (UNIFIED_SPEC 7.2, "The lineage", rules 1 to 4; T6): the same row for every kind at every depth, in
// the panel and on the phone's "Lineage" screen. A 16px outline icon says the kind; line 1 is the name (a task or a
// title in the name weight, a command in the code face, a question in the regular face); line 2 the kind in words, then
// who. On the desktop the row ends in the state word over the time, in tabular figures, and neither is ever cut; on the
// phone it ends in the state word alone and the time joins line 2.
//
// The whole row is one target: a link when it opens a thread, a button when it shows something inside this one. Its one
// other target is the quiet disclosure ("Show what it started", "Hide what it started"); a row without one keeps its
// room, so the state words end on one edge. Nothing sits under a row: no actions, no Inspect, no Focus. Three levels
// are drawn; a third-level row that started something has one link under it, "12 more inside", which opens that thread.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { hashOf, phone } from "../route";
import { Ic, dur, now, ran } from "../ui";
import { agoSaid } from "./agoSaid";
import { LINEAGE_DEPTH, LINEAGE_ICON, isLive, moreInside, rowName, rowStateShown, shownRows, underCount } from "./lineage";
import type { LineageNode, LineageTarget } from "./lineage";
import { t as say } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";

/** The address a row's link opens, when it opens a thread (or a run inside one). */
export function hrefOf(t: LineageTarget): string | null {
  if (t.kind === "thread") return hashOf({ project: t.project, screen: { kind: "thread", id: t.thread } });
  if (t.kind === "run") return hashOf({ project: t.project, screen: { kind: "thread", id: t.thread, run: t.run } });
  return null;
}

/** The time under a row's state word: how long it has run, how long it took, or how long ago it started. */
export function rowTime(n: Pick<LineageNode, "state" | "at" | "end">, at: number): string {
  if (!n.at) return "";
  if (isLive(n.state)) return ran(at - n.at);
  if (n.end && n.end > n.at) return dur(n.end - n.at);
  return agoSaid(n.at, at);
}

export interface RowContext {
  /** The row for where the member is: one tone step, `aria-current="location"`, and it cannot be pressed. */
  current?: string | null;
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
  /** A row that shows something inside this thread (a tool call's output, a second opinion's card). */
  onShow: (target: LineageTarget, from: HTMLElement) => void;
  /** A link was followed (the panel over the pane closes, the phone's screen steps away). */
  onFollow?: () => void;
  /** "Show N more" pressed on a level, by its parent's key ("running" or "idle" for a group of "Started from here"). */
  allShown: (key: string) => boolean;
  showAll: (key: string) => void;
}

export function LineageRow(props: { node: LineageNode; depth: number; ctx: RowContext }): JSX.Element {
  const n = () => props.node;
  const current = () => !!props.ctx.current && props.ctx.current === n().key;
  const href = () => (current() ? null : hrefOf(n().target));
  const shows = () => !current() && (n().target.kind === "job" || n().target.kind === "block");
  // A third-level row that started something carries on in its own thread: one link, never a fourth indent.
  const deep = () => props.depth >= LINEAGE_DEPTH && underCount(n()) > 0;
  const hasKids = () => props.depth < LINEAGE_DEPTH && n().children.length > 0;
  const open = () => hasKids() && props.ctx.isOpen(n().key);
  const listId = () => `lnr-${n().key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const time = () => rowTime(n(), now());
  const named = () => (time() ? say("threadBoot.note.pair", { a: rowName(n()), b: time() }) : rowName(n()));
  const body = () => (
    <>
      <Ic i={LINEAGE_ICON[n().kind]} class="ic s lnr-i" />
      <span class="lnr-t">
        <span class={n().code ? "lnr-1 one code" : n().question ? "lnr-1 one lnr-q" : "lnr-1 one"}>{n().name}</span>
        <span class="lnr-2 one">
          {n().who}
          <Show when={phone() && time()}>{(t) => <span class="num">{say("thread.lineage.andTime", { time: t() })}</span>}</Show>
        </span>
      </span>
      <span class="lnr-e">
        {/* Idle is what a row is unless it says so: its group's head says "Idle" once. Every other state is said. */}
        <Show when={rowStateShown(n().state)}>
          {(s) => <span class={s().tone === "bad" ? "lnr-s bad" : s().tone === "quiet" ? "lnr-s q" : "lnr-s"}>{s().word}</span>}
        </Show>
        <Show when={!phone() && time()}>
          {(t) => <span class="lnr-ts num">{t()}</span>}
        </Show>
      </span>
    </>
  );
  return (
    <li class="lnr" data-key={n().key} data-kind={n().kind} data-state={n().state} data-depth={props.depth}>
      <div class="lnr-r" data-current={current() ? "" : undefined}>
        <Show
          when={href()}
          fallback={
            <Show
              when={shows()}
              fallback={
                <span class="lnr-b" aria-current={current() ? "location" : undefined} aria-label={named()}>
                  {body()}
                </span>
              }
            >
              <button
                type="button"
                class="lnr-b"
                aria-haspopup={n().target.kind === "job" ? "dialog" : undefined}
                aria-label={named()}
                onClick={(e) => props.ctx.onShow(n().target, e.currentTarget)}
              >
                {body()}
              </button>
            </Show>
          }
        >
          {(h) => (
            <a class="lnr-b" href={h()} aria-label={named()} onClick={() => props.ctx.onFollow?.()}>
              {body()}
            </a>
          )}
        </Show>
        <Show when={hasKids()} fallback={<span class="lnr-x" aria-hidden="true" />}>
          <button
            type="button"
            class="ib lnr-x"
            aria-expanded={open() ? "true" : "false"}
            aria-controls={open() ? listId() : undefined}
            aria-label={open() ? say("thread.lineage.hideStarted") : say("thread.lineage.showStarted")}
            title={open() ? say("thread.lineage.hideStarted") : say("thread.lineage.showStarted")}
            onClick={() => props.ctx.toggle(n().key)}
          >
            <Ic i="i-chev" class="ic s chv" />
          </button>
        </Show>
      </div>
      <Show when={deep() && hrefOf(n().target)}>
        {(h) => (
          <a class="lk lnr-more" href={h()} onClick={() => props.ctx.onFollow?.()}>
            {moreInside(underCount(n()))}
          </a>
        )}
      </Show>
      <Show when={open()}>
        <LineageLevel nodes={n().children} depth={props.depth + 1} parent={n().key} ctx={props.ctx} id={listId()} />
      </Show>
    </li>
  );
}

/**
 * One level of rows: 8 at the top and 4 inside, what failed or is stuck and then what runs kept in sight first (up to
 * 12 and 6), the rest behind "Show N more". A level steps in 16px, with a 1px hairline.
 */
export function LineageLevel(props: { nodes: readonly LineageNode[]; depth: number; parent: string; ctx: RowContext; id?: string; labelledby?: string }): JSX.Element {
  const shown = () => shownRows(props.nodes, props.depth === 1, props.ctx.allShown(props.parent));
  return (
    <>
      <ul class={props.depth > 1 ? "lnl lnl-in" : "lnl"} id={props.id} aria-labelledby={props.labelledby}>
        <For each={shown().rows} keyed={(n) => n.key}>
          {(n) => <LineageRow node={n()} depth={props.depth} ctx={props.ctx} />}
        </For>
      </ul>
      <Show when={shown().hidden > 0}>
        <button type="button" class="lk lnl-all" onClick={() => props.ctx.showAll(props.parent)}>
          {say("thread.note.showMore", { n: String(shown().hidden) })}
        </button>
      </Show>
    </>
  );
}
