// The trail (wiki ux/structured-breadcrumbs, "visual spec"): the screens above the one shown, root first, each a real link.
// It holds ancestors only: the screen's own title is the next element, as it always was. An empty trail draws nothing at
// all, so a header with none is exactly the header it is today.
//
// A plain press climbs (`shell/breadcrumbs.ts` `climb`); one with a key held is the browser's (a new tab) or a pop-out's.
// What does not fit folds into `…`, whose menu always lists every screen above, so its rows never change with the width.
// The room is read from the header's width in steps, by one ResizeObserver a header, never from the words.
//
// Imported from here, never through `kit/index.ts`: it reads the app's structure (names, rows, pop-outs), which no other
// kit part needs.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { hashOf } from "../route";
import { climb, crumbsShown, isRootCrumb, roomOf, type Crumb, type Room } from "../shell/breadcrumbs";
import { askPopoutTarget, deliverablePopoutTarget, takePopoutClick, threadPopoutTarget, type PopoutTarget } from "../shell/popout";
import { useRow } from "../sync";
import { Ic, ProjectIcon, str } from "../ui";
import { letters } from "../i18n/spacing";
import { t } from "../i18n/t";
import { phone } from "./frame";
import { Menu } from "./Menu";
import { markTitle } from "./trailTitle";
import "./crumbs.css";

export interface CrumbsProps {
  /** The screens above, root first (`useTrail` `drawn`). None: nothing is drawn. */
  trail: readonly Crumb[];
  /** On the title's row, or a row over it. */
  shape?: "inline" | "stacked";
  /** The trail's name for a screen reader: "Breadcrumb", "Path" in Files, "Breadcrumb, second pane" in a split. */
  label?: string;
  /** The room there is, where the header knows better than its width (a file's bar). Left out: by the header's width. */
  room?: Room;
  /** The bar holds tools and more beside its title: where only the parent would be named, `…` alone, whose list names every one. */
  crowded?: boolean;
  /** Files' path bar: the folder shown is the last of the path, with no title after it. */
  leaf?: string;
  /** What `…` opens in place of its own menu, where the screen has the whole path in a sheet already (Files on a phone). */
  onMore?: () => void;
  /** What a press does in place of `climb`: a file open in place runs its close steps first (`leaveInPlace`). */
  onGo?: (to: Crumb) => void;
}

/** What a crumb opens in a window of its own, for the press that asks for one. */
function popoutOf(c: Crumb): PopoutTarget | null {
  const s = c.to?.screen;
  const title = c.pending ? null : c.label;
  if (s?.kind === "thread" && !s.run && !s.lineage) return threadPopoutTarget(s.id, c.to!.project, title);
  if (s?.kind === "needs" && s.ask) return askPopoutTarget(s.ask, c.to!.project, title);
  if (s?.kind === "deliverable" && !s.page) return deliverablePopoutTarget(s.id, c.to!.project, title);
  return null;
}

/** A crumb's icon: a project's own, else the sprite's. */
function CrumbMark(props: { crumb: Crumb }): JSX.Element {
  const icon = () => props.crumb.icon;
  const project = useRow("project", () => {
    const i = icon();
    return i.kind === "project" ? i.id : null;
  });
  const drawn = () => {
    const i = icon();
    return i.kind === "sprite" ? i.i : null;
  };
  return (
    <Show when={drawn()} fallback={<ProjectIcon name={str(project()?.name) || props.crumb.label} icon={project()?.icon} class="u-cr-i" />}>
      {(i) => <Ic i={i()} class="u-ic u-cr-i" />}
    </Show>
  );
}

/** A name this short is never cut. */
const short = (c: Crumb): boolean => c.label.length < 6;

const Chevron = (): JSX.Element => <Ic i="i-chev" class="u-ic u-cr-c" />;

export function Crumbs(props: CrumbsProps): JSX.Element {
  const [nav, setNav] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
  const [measured, setMeasured] = createSignal<Room>("wide", { ownedWrite: true });
  const shape = () => props.shape ?? "inline";
  const room = (): Room => {
    const r = props.room ?? (phone() ? "tight" : measured());
    return props.crowded && r === "tight" ? "one" : r;
  };
  const drawn = createMemo(() => crumbsShown(props.trail, room()));
  const any = createMemo(() => props.trail.length > 0 || !!props.leaf);
  // The least the row is drawn at, beside a title that would else be cut (crumbs.css): what each of its parts keeps there,
  // a finger's 44px at least (`--u-cr-m`). A name never cut (`data-short`) is taken by its letters.
  const least = createMemo(() => {
    const { lead, folded, tail } = drawn();
    const named = [...lead, ...tail].map((c, i) => {
      const root = i === 0 && lead.length > 0 && isRootCrumb(c);
      return short(c) ? 24 + letters(c.label) * 6 + (root ? 20 : 0) : root ? 72 : 48;
    });
    // (`…` first in the row has the rest of a finger's target over the gutter: `--u-cr-reach`.)
    return [...named.map((px) => `max(${px}px, var(--u-cr-m, 0px))`), ...(folded ? [lead.length ? "max(36px, var(--u-cr-m, 0px))" : "36px"] : [])].join(" + ");
  });
  /** Nothing in it gives way (`…`, names never cut): the row keeps its width, and what stands beside it gives way. */
  const firm = createMemo(() => !props.leaf && [...drawn().lead, ...drawn().tail].every(short));

  // The header it stands in says its shape for the sheets (`data-trail`), only while a trail is drawn, and its width in
  // steps: written when the step changes, so a drag of the sidebar's edge between two steps draws nothing again.
  createEffect(
    // The last one drawn stays in `nav` once the trail is gone: none then.
    () => [any() ? nav() : null, shape()] as const,
    ([el, as]) => {
      const header = el?.closest<HTMLElement>("header, [data-trail-host]") ?? el?.parentElement;
      if (!header) return undefined;
      header.setAttribute("data-trail", as);
      // Its first word comes before the frame is painted, after layout: nothing is measured in this step.
      const ro =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver((all) => {
              const e = all[all.length - 1]!;
              const width = e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width;
              if (width > 0) setMeasured(roomOf(width));
            });
      ro?.observe(header);
      return () => {
        ro?.disconnect();
        header.removeAttribute("data-trail");
      };
    },
  );

  // The title it leads to is the page the reader is on; in Files' path bar the last item is.
  createEffect(
    () => (any() && !props.leaf ? nav() : null),
    (el) => (el ? markTitle(el) : undefined),
  );

  // The room it has, for the sheet of a header that puts something away for the title (unified.css).
  createEffect(
    () => [any() && shape() === "inline" ? nav() : null, room()] as const,
    ([el, r]) => {
      const header = el?.closest<HTMLElement>("header, [data-trail-host]");
      if (!header) return undefined;
      header.setAttribute("data-trail-room", r);
      return () => header.removeAttribute("data-trail-room");
    },
  );

  const go = (c: Crumb) => (props.onGo ? props.onGo(c) : climb(c));
  const press = (e: MouseEvent, c: Crumb) => {
    const own = popoutOf(c);
    if (own && takePopoutClick(e, () => own)) return;
    // With a key held a link is the browser's: a new tab, a new window.
    if (c.to && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
    // Taken here, ahead of the app's own link handler, which would open it as a jump (`route.ts` `linkMove`).
    e.preventDefault();
    go(c);
  };
  const inside = (c: () => Crumb, first: boolean) => (
    <>
      <span class="u-cr-g">
        <Show when={first && isRootCrumb(c())}>
          <CrumbMark crumb={c()} />
        </Show>
        {/* Its own direction (never a `<bdi>` inside: the ellipsis is the box's, so a name cut is cut at its own end). */}
        <span class="u-cr-l" dir="auto">
          {c().label}
        </span>
      </span>
      <Chevron />
    </>
  );
  /** `at`: where it stands in the row: the first alone may carry its icon; the parent is cut last. */
  // A name people gave: one that ends in `(B)` names no key (`data-tip-keys=""`).
  const item = (c: () => Crumb, at: { first: boolean; parent: () => boolean }) => (
    <li class="u-cr-it" data-parent={at.parent() ? "" : undefined} data-root={at.first && isRootCrumb(c()) ? "" : undefined} data-short={short(c()) ? "" : undefined}>
      <Show
        when={c().to}
        fallback={
          <button type="button" class="u-cr-a" title={c().label} data-tip-keys="" onClick={(e) => press(e, c())}>
            {inside(c, at.first)}
          </button>
        }
      >
        {(to) => (
          <a class="u-cr-a" href={hashOf(to())} title={c().label} data-tip-keys="" draggable="false" onClick={(e) => press(e, c())}>
            {inside(c, at.first)}
          </a>
        )}
      </Show>
    </li>
  );
  /** `…` as it is drawn, glyph to chevron: a finger's target starts over the gutter (crumbs.css), its menu on the glyph's line. */
  const seen = {
    getBoundingClientRect: () => {
      const more = nav()?.querySelector(".u-cr-more");
      if (!more) return new DOMRect();
      const [box, g, c] = [more, more.firstElementChild!, more.lastElementChild!].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
      const left = Math.min(g.left, c.left);
      return new DOMRect(left, box.top, Math.max(g.right, c.right) - left, box.height);
    },
  };
  const menu = createMemo(() => props.trail.map((c) => ({ value: c.key, label: c.label, lead: () => <span class="u-ic u-cr-lead"><CrumbMark crumb={c} /></span> })));
  return (
    <Show when={any()}>
      <nav class="u-cr" aria-label={props.label ?? t("common.kit.breadcrumb")} data-shape={shape()} data-room={room()} data-firm={firm() ? "" : undefined} style={{ "--u-cr-least": `calc(${least() || "0px"})` }} ref={(el: HTMLElement) => void setNav(() => el)}>
        <ol role="list">
          <For each={drawn().lead} keyed={false}>
            {(c, i) => item(c, { first: i === 0, parent: () => !drawn().folded && i === drawn().lead.length - 1 })}
          </For>
          <Show when={drawn().folded}>
            <li class="u-cr-it u-cr-fold">
              <Show
                when={!props.onMore}
                fallback={
                  <button type="button" class="u-cr-a u-cr-more" aria-label={t("common.kit.fullPath")} title={t("common.kit.fullPath")} aria-haspopup="dialog" onClick={() => props.onMore?.()}>
                    <span class="u-cr-g" aria-hidden="true">
                      …
                    </span>
                    <Chevron />
                  </button>
                }
              >
              <Menu
                label={t("common.kit.fullPath")}
                triggerClass="u-cr-a u-cr-more"
                menuClass="u-cr-menu"
                anchor={seen}
                trigger={
                  <>
                    <span class="u-cr-g" aria-hidden="true">
                      …
                    </span>
                    <Chevron />
                  </>
                }
                items={menu()}
                onSelect={(key) => {
                  const c = props.trail.find((x) => x.key === key);
                  if (c) go(c);
                }}
              />
              </Show>
            </li>
          </Show>
          <For each={drawn().tail} keyed={false}>
            {(c, i) => item(c, { first: false, parent: () => i === drawn().tail.length - 1 })}
          </For>
          <Show when={props.leaf}>
            {(leaf) => (
              <li class="u-cr-it u-cr-leaf">
                <span class="u-cr-l" dir="auto" aria-current="page" title={leaf()}>
                  {leaf()}
                </span>
              </li>
            )}
          </Show>
        </ol>
      </nav>
    </Show>
  );
}
