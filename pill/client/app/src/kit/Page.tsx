// The page shell and its bar (spec 5.1; K14): one bar, one body, on a measure. The bar holds the way up (`trail`, the
// screens above this one: `shell/ScreenTrail.tsx`), the screen's one name, a sub line and the tools. The trail is handed in
// drawn: it reads the app's structure, which no kit part does (`kit/Crumbs.tsx`). Back is the system's: a swipe, a key.
//
// layout: "wide" (a list or a table, centred on --u-wide beyond it), "reading" (760, a page), "full" or "split" (the
// screen lays out its own body; the bar runs the pane's width). The bar gets its rule once something scrolls under it.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { SyncChromeStatus, SyncOfflineBar } from "../shell/InitialSync";

export type PageLayout = "wide" | "reading" | "full" | "split";

export interface PageProps {
  title: string;
  sub?: string;
  /** The screens above this one, on the title's row: `<ScreenTrail />`. Left out: a root screen. */
  trail?: JSX.Element;
  tools?: JSX.Element;
  layout?: PageLayout;
  /** The title's id, for a detail that names itself by it (ruling 11 moves the focus to it). */
  titleId?: string;
  /** The heading level of the title: 1 for a screen, 2 for a detail beside its list (ruling 11). */
  level?: 1 | 2;
  class?: string;
  ref?: (el: HTMLElement) => void;
  titleRef?: (el: HTMLHeadingElement) => void;
  /**
   * What stands right after the title in the bar, outside the heading (a tier chip: "Custom"), so the title's own
   * words stay the page's name. Left out: nothing, and the bar is as it always was.
   */
  titleEnd?: JSX.Element;
  /**
   * What stays at the page's foot under its body (a form's saving action on the phone): outside the body that scrolls,
   * so nothing the body holds is ever drawn under it. Left out: none.
   */
  foot?: JSX.Element;
  children?: JSX.Element;
}

export function Page(props: PageProps): JSX.Element {
  const [under, setUnder] = createSignal(false);
  const own = () => props.layout === "full" || props.layout === "split";
  const title = () =>
    props.level === 2 ? (
      <h2 class="u-bar-t" id={props.titleId} tabindex={-1} ref={(el) => props.titleRef?.(el)}>
        {props.title}
      </h2>
    ) : (
      <h1 class="u-bar-t" id={props.titleId} tabindex={-1} ref={(el) => props.titleRef?.(el)}>
        {props.title}
      </h1>
    );
  return (
    <section class={props.class ? `u-page ${props.class}` : "u-page"} data-layout={props.layout ?? "wide"} ref={(el) => props.ref?.(el)}>
      <header class="u-bar" data-under={under() ? "1" : undefined}>
        {props.trail}
        <div class="u-bar-who">
          {title()}
          <Show when={props.titleEnd}>{(end) => <span class="u-bar-end">{end()}</span>}</Show>
          <Show when={props.sub}>
            <p class="u-bar-sub">{props.sub}</p>
          </Show>
        </div>
        <div class="u-bar-tools">
          <SyncChromeStatus />
          {props.tools}
        </div>
      </header>
      {/* Offline: a row of its own between the bar and the body (waves/active #19262). */}
      <SyncOfflineBar />
      <div class="u-body" onScroll={(e) => !own() && setUnder(e.currentTarget.scrollTop > 2)}>
        <Show when={!own()} fallback={props.children}>
          <div class="u-col">{props.children}</div>
        </Show>
      </div>
      <Show when={props.foot}>{(foot) => <div class="u-pfoot">{foot()}</div>}</Show>
    </section>
  );
}
