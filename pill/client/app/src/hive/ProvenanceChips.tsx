// Where something came from, said as a quiet chip: "from '<Discussion>', 2m ago" (Hive Mind v2 legibility). A chip
// opens its Discussion, and a pointer resting on it (or the keyboard reaching it) warms that Discussion first, so it
// opens drawn. The strip on a Discussion's screen (`ProvenanceChips`) draws nothing at all when there is nothing to say.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { openThread } from "../route";
import { cancelWarmIntent, usePicks, useRow, useRows, warm, warmIntent } from "../sync";
import { Ic, now, str } from "../ui";
import { shortAgo } from "../shell/threadOrder";
import { decisionSpec } from "./decisions";
import { ageWords, chipTitle, isProjectDiscussion, nameDir, provenanceChips, sourceName } from "./provenance";
import type { ProvenanceChip } from "./provenance";
import { moreEnds } from "./moreEnds";
import { agoSaid } from "./agoSaid";
import { focusClear } from "./focusClear";
import "./legibility.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";
import { labelled } from "../i18n/join";

/** "2m ago", "just now": the app's short clock words, said as a time past. */
export function agoWords(at: number | null | undefined, nowMs = now()): string {
  return agoSaid(shortAgo(at ?? null, nowMs));
}

/** The hover, focus and press handlers that warm a Discussion before it is opened. */
function warmProps(thread: () => string | null | undefined) {
  return {
    onPointerEnter: () => {
      const t = thread();
      if (t) warmIntent(t);
    },
    onPointerLeave: () => {
      const t = thread();
      if (t) cancelWarmIntent(t);
    },
    onFocus: () => {
      const t = thread();
      if (t) warm(t);
    },
    onPointerDown: () => {
      const t = thread();
      if (t) warm(t);
    },
  };
}

/**
 * A link to the Discussion something came from: "from '<title>', 2m ago", opening it (with its project) on a press.
 * Its title is read by id; a Discussion that cannot be read says "another discussion", never an id.
 */
export function SourceLink(props: { thread: string; project?: string | null; at?: number | null; age?: string; class?: string; what?: string }): JSX.Element {
  const row = useRow("thread", () => props.thread);
  const title = () => sourceName(str(row()?.title));
  const when = () => (props.age ? ageWords(props.age) : agoWords(props.at));
  const project = () => props.project ?? (str(row()?.project) || null);
  return (
    <a
      class={props.class ? `hv-src ${props.class}` : "hv-src"}
      href={project() ? `#/p/${encodeURIComponent(project()!)}/t/${encodeURIComponent(props.thread)}` : `#/t/${encodeURIComponent(props.thread)}`}
      aria-label={chipTitle(props.what, title(), when())}
      title={chipTitle(props.what, title(), when())}
      onClick={(e) => {
        e.preventDefault();
        openThread(props.thread, project());
      }}
      {...warmProps(() => props.thread)}
    >
      <SourceWords name={title()} when={when()} />
    </a>
  );
}

/**
 * A chip's body, linked or not: the from icon, then "from '<Discussion>', 2m ago", the name in the page's ink and the
 * rest muted. The words run their own way (`dir="auto"`: "from" leads, on either page). The name is kept apart and
 * runs its own way too (`bdi`, its `dir` said by its first letter: `nameDir`), so an Arabic or Hebrew one never pulls
 * the time's number across it; and it is the one part cut short, at its own end (right to left, its left), so "from"
 * and the time always show and a long name keeps its first words in either script. The quotes are the sentence's, not
 * the name's: a name cut short still closes its quote, and the slack an ellipsis leaves stays between the two, never
 * a wider space after "from" (right to left) nor one before the comma.
 */
function SourceWords(props: { name: string; when: string }): JSX.Element {
  return (
    <>
      <Ic i="i-from" class="ic s hv-ic" />
      <span class="hv-src-t" dir="auto">
        <span class="hv-src-w">{t("project.source.open")}</span>
        <bdi class="hv-src-n" dir={nameDir(props.name)}>{props.name}</bdi>
        <span class="hv-src-w">{props.when ? t("project.source.shutWhen", { when: props.when }) : t("project.source.shut")}</span>
      </span>
    </>
  );
}

/** One chip of a Discussion's strip. */
function Chip(props: { chip: ProvenanceChip; project: string | null }): JSX.Element {
  return (
    <li class="hv-chip" data-kind={props.chip.kind}>
      <Show
        when={props.chip.thread}
        fallback={
          // HM-6 named a source no Discussion here goes by: said, not linked.
          <span class="hv-src hv-src-off" title={chipTitle(props.chip.what, props.chip.source ?? "", ageWords(props.chip.age))}>
            <SourceWords name={sourceName(props.chip.source)} when={ageWords(props.chip.age)} />
          </span>
        }
      >
        {(t) => <SourceLink thread={t()} project={props.project} at={props.chip.at} age={props.chip.age} what={props.chip.what} />}
      </Show>
      <span class="u-sr">{labelled("", props.chip.what)}</span>
    </li>
  );
}

/** The thread's fields the strip reads, as one key: a row's every other update (a turn streaming) redraws nothing. */
const threadKey = (t: Row): string => JSON.stringify([str(t.id), str(t.title), str(t.short_desc), str(t.summary), t.outcomes ?? null, str(t.project)]);

/**
 * The quiet strip on a project Discussion's screen: what reached it from its siblings (a decision it replaced, active
 * decisions that bear on it), at most three, one per source Discussion. Nothing drawn when there is nothing, nor on a
 * thread that is not a Discussion (a helper, a routine's run, a hidden check-in).
 *
 * HM-6's context lines are not read here: the hub sends that block with a turn and keeps it out of the transcript, so
 * any such line in a transcript is only quoted text, never the hub's provenance (`parseContextLines` stays for when the
 * hub keeps it as a field of its own).
 */
export function ProvenanceChips(props: { thread: Row | null | undefined; project: string | null }): JSX.Element {
  const discussion = () => isProjectDiscussion(props.thread);
  const decisions = useRows("decision", () => (discussion() ? decisionSpec(props.project) : null));
  // The project's Discussions' titles and Outcomes, from the list's snapshot, once there is a decision to match.
  const picks = usePicks(() => (props.project && discussion() && decisions().length > 0 ? { kind: "thread", where: { project: props.project } } : null), ["title", "outcomes"]);
  const thread = createMemo(() => (props.thread && discussion() ? threadKey(props.thread) : null));
  const chips = createMemo(() => {
    const key = thread();
    if (!key || !props.project) return [];
    const [id, title, short_desc, summary, outcomes] = JSON.parse(key) as [string, string, string, string, unknown];
    const { keys, picked } = picks();
    const threads = keys.map((k) => ({ ...picked[k], id: k }));
    return provenanceChips({ thread: { id, title, short_desc, summary, outcomes }, decisions: decisions(), threads });
  });
  // The strip's fades (`moreEnds`) and a keyed chip scrolled clear of them (`focusClear`), watched here and let go when
  // the strip goes: the ref only keeps the element.
  const [strip, setStrip] = createSignal<HTMLUListElement>();
  createEffect(
    () => (chips().length > 0 ? strip() : undefined),
    (el) => {
      if (!el) return undefined;
      const ends = moreEnds(el);
      const clear = focusClear(el);
      return () => {
        ends();
        clear();
      };
    },
  );
  return (
    <Show when={chips().length > 0}>
      {/* One line: chips side by side, the strip scrolling sideways when they run past the pane (never down). */}
      <ul class="hv-chips" aria-label={t("project.source.list")} data-scroll-x="" ref={setStrip}>
        <For each={chips()} keyed={(c) => c.key}>
          {(c) => <Chip chip={c()} project={props.project} />}
        </For>
      </ul>
    </Show>
  );
}
