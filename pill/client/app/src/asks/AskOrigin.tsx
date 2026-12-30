// Where an ask comes from, as a way back to it: its project (`tag`, by its icon), who asked, in which thread (its name
// opens it), about which task (its title opens it on its outcome). And Open thread, the same way back as a button.
// Shared by the card, the ask's own screen, the quick view and an access request's page, so each opens where it was raised.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { go, hashOf, openThread, type Place } from "../route";
import { warm } from "../sync";
import { Ic, cap, str } from "../ui";
import { linkedTask, originOf, sameName, sourceThread } from "./lead";
import { useViews, viewPlace } from "../views/data";
import { pageAttribution, viaWords } from "../views/model";
import "./ask-origin.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import { nameGap } from "../i18n/join";

/**
 * A link in the line: a real address (a new tab, a copied link), the app's own way there on a plain click. A link, not
 * a button, as it goes somewhere and reads as words in the line (a button is never inline in Chrome).
 */
export function To(props: { to: Place; onNear?: () => void; children: JSX.Element }): JSX.Element {
  return (
    <a
      class="ask-from-l"
      href={hashOf(props.to)}
      onPointerEnter={() => props.onNear?.()}
      onPointerDown={() => props.onNear?.()}
      onFocus={() => props.onNear?.()}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(props.to);
      }}
    >
      {/* A title of its own language, isolated: it reads its own way and never turns the words around it. */}
      <bdi>{props.children}</bdi>
    </a>
  );
}

/** What the line reads of what was asked: an ask's row as it is, or the few of these an access request has. */
export type AskedFields = { thread?: unknown; project?: unknown; item?: unknown; title?: unknown; raised?: unknown };

/**
 * The line under an ask's title: `<who> in <thread>, about <task>`, the thread and the task each opening. The words are
 * one phrase in their own direction (`.ask-from-t`), so on a right-to-left page they still read in order, after the
 * project on the page's own start edge.
 */
export function AskOrigin(props: { ask: AskedFields; thread?: Row | null; role?: Row | null; item?: Row | null; inThread?: boolean; class?: string; tag?: JSX.Element }): JSX.Element {
  const src = () => sourceThread(props.ask, props.thread);
  const task = () => linkedTask(props.ask, props.item);
  // Who asked: the role of the thread that raised it, or Hive in a project.
  const o = () => originOf({ who: cap(str(props.role?.name)) || (props.thread?.project ? "Hive" : ""), thread: src()?.id, item: str(props.item?.title), inThread: props.inThread });
  const threadName = () => str(props.thread?.title).trim() || t("inbox.from.itsThread");
  // Who asked, unless the thread beside it goes by the same name: that is said once, as the link.
  const who = () => (o().thread && src() && sameName(o().who, threadName()) ? "" : o().who);
  const near = () => {
    const s = src();
    if (s) warm(s.id);
  };
  // Raised by a View the member was viewing (`raised.by.kind == "page"`, Sidebar Pages S4): said as the View, never a
  // thread, with the View's title opening it where it is still there.
  const views = useViews();
  const viaPage = () => pageAttribution(props.ask.raised as Row | null | undefined, views());
  return (
    <Show when={o().shown || props.tag || viaPage()}>
      {/* One element, so a row it sits in (the ask's screen: Copy ID, More) keeps its own controls together. */}
      <p class={`${props.class ?? "q"} ask-from${viaPage() ? " ask-from-view" : ""}`}>
        {/* Its project, by its icon and name (Asks v2, slice 4), before who asked. */}
        {props.tag}
        <span class="ask-from-t" dir="auto">
          <Show when={viaPage()}>
            {(a) => (
              <Show when={a().view} fallback={<span class="ask-from-v">{viaWords("")}</span>}>
                {(v) => (
                  <span class="ask-from-v">
                    {t("inbox.from.viaOpen")}
                    <To to={viewPlace(v())}>{a().title}</To>
                    {t("inbox.from.viaShut")}
                  </span>
                )}
              </Show>
            )}
          </Show>
          {/* A role's name is a member's own words too, isolated as a title is, so the app's words alone set the way. */}
          <Show when={!viaPage() && who()}>
            <span class="ask-from-w"><bdi>{who()}</bdi></span>
          </Show>
          <Show when={!viaPage() && o().thread && src()}>
            {(s) => (
              <>
                <span>{who() ? `${nameGap(who(), t("inbox.from.in"))}${t("inbox.from.in")}${nameGap(t("inbox.from.in"), threadName())}` : ""}</span>
                <To to={{ project: s().project, screen: { kind: "thread", id: s().id } }} onNear={near}>
                  {threadName()}
                </To>
              </>
            )}
          </Show>
          <Show when={o().item && o().item!.trim() !== str(props.ask.title).trim()}>
            <span>{o().who || o().thread || viaPage() ? `${t("inbox.from.about")}${nameGap(t("inbox.from.about"), o().item!)}` : ""}</span>
            <Show when={task()} fallback={<span class="ask-from-i"><bdi>{o().item}</bdi></span>}>
              {(place) => <To to={place()}>{o().item}</To>}
            </Show>
          </Show>
        </span>
        {/* A Home View's ask is the member's own: no project, no one else sees it. Its own line, in the same element. */}
        <Show when={viaPage() && !str(props.ask.project)}>
          <span class="ask-from-note">{t("inbox.from.homeView")}</span>
        </Show>
      </p>
    </Show>
  );
}

/**
 * Open thread: to the thread the ask was raised in, warmed as the pointer comes. `bare` draws the icon alone, named for
 * a screen reader and by its title, where a header has no room for the words.
 */
export function OpenThread(props: { thread: string; project: string | null; class: string; bare?: boolean }): JSX.Element {
  const near = () => warm(props.thread);
  return (
    <button
      type="button"
      class={props.class}
      aria-label={props.bare ? t("inbox.w.openThread") : undefined}
      title={props.bare ? t("inbox.w.openThread") : undefined}
      onPointerEnter={near}
      onPointerDown={near}
      onFocus={near}
      onClick={() => openThread(props.thread, props.project)}
    >
      <Show when={props.bare} fallback={<Ic i="i-open" class="ic s" />}>
        <Ic i="i-open" />
      </Show>
      <Show when={!props.bare}>{t("inbox.w.openThread")}</Show>
    </button>
  );
}

/** Raised in a thread that started on a channel (ruling 7): kept in `focusQueue.ts`, pure, for the list, the open ask and the Quick review. */
export { fromChannel } from "./focusQueue";
