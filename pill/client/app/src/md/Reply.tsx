// An agent's words in a thread: markdown as `Words` draws it, with the
// blocks the app draws itself put in their places: a `chart` or a `table`
// natively, an `html-view` in its sandbox, a shell block with Play, and a
// pill.link card it names (`[[pill:card:crd_…]]`) as the In-app chat draws one.
// While a reply streams, a block still open stays markdown until it closes.

import { For, Match, Switch, createMemo, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Words } from "./Words";
import { namesCard, slots, split } from "./split";
import type { Piece, Slotted } from "./split";
import { Chart } from "../viz/Chart";
import { Table } from "../viz/Table";
import { HtmlView } from "../viz/HtmlView";
import { Ic } from "../ui";
import { Play } from "../jobs/Play";
import { CardWaiting, ThreadCard } from "../chat/ThreadCard";
import { cardsFeatureState } from "../chat/cardsData";
import { directives, kindOf, nameOf, openThreadFile, readText, threadNode } from "../files/threadFile";
import { openBeside } from "../thread/besideStore";
import type { Directive } from "../files/threadFile";
import { viewIdOf } from "../files/fileLinks";
import { Show, createEffect, createSignal } from "solid-js";
import { bodyLangs } from "./bodyLang";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";

/** Whether a text holds anything but markdown (a block the app draws, a card it names), so plain replies skip the split. */
const special = (text: string) => /```\s*(chart|table|html-view|sh|bash|zsh|shell|console|shell-session)\b/i.test(text) || namesCard(text);

/** `messageable`: whether the thread takes messages; one that does not (a task, a helper, a routine's run) has nothing to comment into. */
type Part = Piece | { kind: "directive"; directive: Directive };
type Slot = Slotted<Part>;
type Md = Extract<Piece, { kind: "md" }>;
type Run = Extract<Piece, { kind: "run" }>;

export function Reply(props: { text: string; live?: boolean; id?: string; thread: string; messageable?: boolean }): JSX.Element {
  // A harness's own directive for a page it made (Codex's Visualize, from before it was turned off for pill) is shown
  // in the app's own view; its private-use marks never reach the screen.
  // Each part keeps its slot while the reply streams (`slots`): the words still arriving are patched in place.
  let was = new Map<string, Slot>();
  // A markdown slot's key holds the whole block it follows: its words' generated ids take a short number for it.
  const short = new Map<string, number>();
  const idOf = (key: string) => {
    let n = short.get(key);
    if (n === undefined) short.set(key, (n = short.size));
    return `${props.id}-${n}`;
  };
  // The script the whole reply is in: a few words between two of its blocks are never told apart from the rest.
  const langOf = bodyLangs();
  const lang = createMemo(() => langOf(props.text));
  const pieces = createMemo<Slot[]>(() => {
    const next = directives(props.text).flatMap((d): Part[] =>
      "directive" in d ? [{ kind: "directive", directive: d.directive }] : special(d.text) ? split(d.text) : [{ kind: "md", text: d.text }],
    );
    const { out, kept } = slots(next, was);
    was = kept;
    return out;
  });
  return (
    <For each={pieces()} keyed={(p) => p.key}>
      {(p, i) => {
        // Only the last part is still arriving: a part above it is told once, not on every word.
        const live = createMemo(() => !!props.live && i() === pieces().length - 1);
        // A slot's key never changes, so its id is made once.
        const id = props.id ? untrack(() => idOf(p().key)) : undefined;
        return <InSlot p={p} live={live} id={id} thread={props.thread} messageable={props.messageable} lang={lang} />;
      }}
    </For>
  );
}

/** One part in its slot: its words, or the block the app draws for it. */
/** `id`: its words' generated-id prefix, made once for the slot. */
function InSlot(props: { p: Accessor<Slot>; live: Accessor<boolean>; id?: string; thread: string; messageable?: boolean; lang: Accessor<string | undefined> }): JSX.Element {
  const p = props.p;
  return (
    <Switch>
      <Match when={p().kind === "md"}>
        <Words text={(p() as Md).text} live={props.live()} id={props.id} thread={props.thread} messageable={props.messageable !== false} lang={props.lang} />
      </Match>
      <Match when={p().kind === "chart"}>
        <Chart spec={(p() as Extract<Piece, { kind: "chart" }>).spec} raw={(p() as Extract<Piece, { kind: "chart" }>).raw} />
      </Match>
      <Match when={p().kind === "table"}>
        <Table spec={(p() as Extract<Piece, { kind: "table" }>).spec} raw={(p() as Extract<Piece, { kind: "table" }>).raw} />
      </Match>
      <Match when={p().kind === "view"}>
        <HtmlView spec={(p() as Extract<Piece, { kind: "view" }>).spec} raw={(p() as Extract<Piece, { kind: "view" }>).raw} thread={props.thread} messageable={props.messageable !== false} />
      </Match>
      <Match when={p().kind === "directive"}>
        <DirectiveView directive={(p() as Extract<Part, { kind: "directive" }>).directive} thread={props.thread} messageable={props.messageable !== false} />
      </Match>
      <Match when={p().kind === "run"}>
        <Play thread={props.thread} body={(p() as Run).body} commands={(p() as Run).commands} lang={(p() as Run).lang} />
      </Match>
      {/* A pill.link card the reply names (`[[pill:card:crd_…]]`): drawn natively, as the In-app chat draws one (PC-3b). */}
      <Match when={p().kind === "card" && cardsFeatureState() === "on"}>
        <ThreadCard id={(p() as Extract<Piece, { kind: "card" }>).id} thread={props.thread} messageable={props.messageable !== false} />
      </Match>
      {/* Before the hub's first welcome (a cold start, or offline): its place, quiet, and nothing read. */}
      <Match when={p().kind === "card" && cardsFeatureState() === "unknown"}>
        <CardWaiting id={(p() as Extract<Piece, { kind: "card" }>).id} />
      </Match>
      {/* On a hub with cards off: the words it was written as, until a welcome says they are on. */}
      <Match when={p().kind === "card"}>
        <Words text={(p() as Extract<Piece, { kind: "card" }>).raw} live={props.live()} id={props.id} thread={props.thread} messageable={props.messageable !== false} lang={props.lang} />
      </Match>
    </Switch>
  );
}

/**
 * A page a harness's directive names, drawn in place in the app's own view (`html-view`: scripts only, nothing
 * reached outside it), read where the thread runs and only inside its folder and the paths it may read. Anything
 * that is not a page is a link to the file.
 */
/** A page as read, or why it is not shown: the hub's words, or the app's own, said as they are drawn. */
type Got = { html?: string; why?: string | (() => string) };
/** Pages a directive named, as read this session (by thread and path): the latest few, the oldest let go. */
const read = new Map<string, Got>();
const READ_MOST = 24;
const remember = (key: string, g: Got) => {
  read.delete(key);
  read.set(key, g);
  while (read.size > READ_MOST) read.delete(read.keys().next().value!);
};

function DirectiveView(props: { directive: Directive; thread: string; messageable: boolean }): JSX.Element {
  const path = () => props.directive.path;
  const page = () => !!path() && kindOf(path()!) === "html";
  const cached = () => (page() ? (read.get(`${props.thread}\u0000${path()}`) ?? null) : null);
  const [got, setGot] = createSignal<Got | null>(cached(), { ownedWrite: true });
  const whySaid = () => {
    const why = got()?.why;
    return typeof why === "function" ? why() : why;
  };
  createEffect(
    () => (page() ? path() : null),
    (p) => {
      if (!p) return void setGot(null);
      const key = `${props.thread}\u0000${p}`;
      // Read once a session: the turn drawn again shows the page it read, without a blank while it is read again.
      const had = read.get(key);
      if (had) return void (remember(key, had), setGot(had));
      setGot(null);
      let live = true;
      const keep = (g: Got) => {
        if (g.html !== undefined) remember(key, g);
        if (live) setGot(g);
      };
      readText(props.thread, p)
        .then(({ text }) => keep(text === null ? { why: () => t("thread.md.cantShow") } : { html: text }))
        .catch((err: unknown) => keep({ why: String((err as Error).message ?? err) || (() => t("thread.md.notOpened")) }));
      return () => void (live = false);
    },
  );
  return (
    <Show when={path()}>
      {(p) => (
        <Show
          when={page() && got()?.html}
          fallback={
            <p class="fdv">
              <button type="button" class="lk" onClick={() => void openThreadFile(props.thread, p(), props.messageable, { wide: props.directive.wide })}>
                {nameOf(p())}
              </button>
              <Show when={whySaid()}>{(why) => <span class="fdv-w">{why()}</span>}</Show>
            </p>
          }
        >
          <div class={{ fdv: true, page: true, wide: props.directive.wide }}>
            <HtmlView spec={{ id: viewIdOf(p()), title: nameOf(p()), html: got()!.html!, height: 160 }} thread={props.thread} messageable={props.messageable} fit />
            {/* The page is a deliverable (DELIVERABLES_UNIFIED_SPEC 17.3): it opens beside the thread, never in a popup. */}
            <button type="button" class="ib fdv-full" aria-label={t("threadBoot.md.openNamed", { name: nameOf(p()) })} title={t("threadBoot.md.open")} onClick={() => openBeside(props.thread, { target: { kind: "node", node: threadNode(props.thread), path: p(), thread: props.thread } })}>
              <Ic i="i-full" />
            </button>
          </div>
        </Show>
      )}
    </Show>
  );
}
