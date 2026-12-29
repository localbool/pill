// An overview's parts: what waits on the member, what is being worked on now, and the latest notices. A project's page shows
// its own (`project/Project.tsx`), Home every project's (`App.tsx`). Each part is drawn only while it has something to
// say, so a quiet project reads quiet. Rows the device holds, the Inbox's own answers (`answerOf`, `answerRows`: the
// same toast, the same Undo), and no part of it asks the hub for anything.

import { For, Show, createEffect, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { fromChannel } from "../asks/AskOrigin";
import { answerOf, answerRows, answering, nameAsksWith } from "../asks/answerRows";
import { askPageIds } from "../asks/askReviewNotes";
import { currencyCode } from "../asks/currency";
import { amountWords } from "../asks/spendApproval";
import { clickStart, groupsOf, moved } from "../asks/focusQueue";
import { gistOf, titleOf } from "../asks/gist";
import { noticePreviewParts } from "../asks/mobileInbox";
import { rowRewrites } from "../asks/held";
import { heldNotices } from "../asks/noticeDismiss";
import { useNoticeProject } from "../asks/noticeProject";
import { openAsk } from "../asks/openAsk";
import { outsideOrDeleting } from "../asks/quick";
import { listedNotice } from "../asks/rowAnswer";
import type { RowAnswer } from "../asks/rowAnswer";
import { rowPressGoes, rowSignature, shiftedRows } from "../asks/rowShift";
import { revalidatePages } from "../asks/pageCache";
import { useModel } from "../model";
import { setEverywhere } from "../queue/scope";
import { go, openThread } from "../route";
import { shortAgo, threadTitle } from "../shell/threadOrder";
import { useRow, useRows } from "../sync";
import "../i18n/catalogs/en/home";
import { t } from "../i18n/t";
import { Ic, ProjectIcon, cap, now, str } from "../ui";
import { atWork, doing } from "./model";
import "./glance.css";

/** One part: its name, and the way to all of it. No count: the sidebar and the dock hold them. */
export function Part(props: { id: string; name: string; more?: string; onMore?: () => void; children: JSX.Element }): JSX.Element {
  return (
    <section class="gl-p" aria-labelledby={props.id}>
      <div class="gl-h">
        <h2 id={props.id}>{props.name}</h2>
        <Show when={props.more}>
          {(words) => (
            <button type="button" class="lk gl-more" onClick={() => props.onMore?.()}>
              {words()}
              <Ic i="i-chev" class="ic s" />
            </button>
          )}
        </Show>
      </div>
      {props.children}
    </section>
  );
}

/** A project's mark, or Home's, before a row that may be any project's. */
function Mark(props: { project: string | null }): JSX.Element {
  const project = useRow("project", () => props.project);
  return (
    <span class="gl-m" title={props.project ? str(project()?.name) : t("common.home")}>
      <Show when={props.project} fallback={<Ic i="i-home" class="ic s" />}>
        <ProjectIcon name={str(project()?.name) || t("common.project")} icon={project()?.icon} />
      </Show>
    </span>
  );
}

/** What one press on an ask's row sends: the Inbox's own tick, when nothing goes outside or is deleted; else none. */
function oneTapOf(a: Row): Extract<RowAnswer, { ok: true }> | null {
  const r = answerOf(a);
  return r.ok && !outsideOrDeleting(a) ? r : null;
}

/** How many tasks wait on an ask's answer. After its title where that is one line; where titles wrap (glance.css), first
    on the line under it, so no title is long enough to hide it. Isolated: right to left, its number would else stand on
    the far side of the words after it. The rows' own words (a title, the line under it, a name) are each written their own
    way (`dir="auto"`, glance.css), so one cut short is cut at its end, never at its first words. */
function Behind(props: { n: number }): JSX.Element {
  return (
    <Show when={props.n > 0}>
      <span class="gl-k num" title={t("home.glance.waitingOn", { n: String(props.n) })}>
        <bdi>{t("home.glance.behind", { n: String(props.n) })}</bdi>
      </span>
    </Show>
  );
}

function AskLine(props: { ask: Row; everywhere: boolean }): JSX.Element {
  const m = useModel();
  const id = () => str(props.ask.id);
  const gist = createMemo(() => gistOf(props.ask, (amount, currency) => amountWords(typeof amount === "number" ? amount : null, currencyCode(currency))));
  const behind = () => Number(props.ask.behind ?? 0);
  // Its answer in one press only when the Inbox's own tick would send it, and nothing goes outside or is deleted.
  const ready = createMemo(() => oneTapOf(props.ask));
  // As an Inbox row does: the pages the ask shows read again when the last read is older than the ask, so a page's
  // notes since are counted in what the press sends ("Send 2 notes", never "Approve"); a part rewritten while it was
  // drawn nowhere is marked as its own draw would (`held.ts`).
  createEffect(
    () => [askPageIds(props.ask), Number(props.ask.rev ?? 0)] as const,
    ([pages, rev]) => revalidatePages(pages, rev),
  );
  createEffect(
    () => [props.ask, Number(props.ask.rev ?? 0)] as const,
    ([a]) => rowRewrites(a),
  );
  // One press answers this row alone: never while its answer is on its way, nor a row that just moved under the
  // pointer (the one above it answered and gone): the Inbox's guard (`rowShift.ts`).
  const press = (e: MouseEvent) => {
    if (!rowPressGoes(id(), clickStart(e), answering())) return;
    void answerRows([props.ask]);
  };
  return (
    <li class="gl-r" data-ask-id={id()}>
      <button type="button" class="gl-o" onClick={() => openAsk(id(), { project: m.projectOf(props.ask) || null })}>
        <Show when={props.everywhere}>
          <Mark project={m.projectOf(props.ask) || null} />
        </Show>
        <span class="gl-w">
          <span class="gl-tl">
            <span class="gl-t" dir="auto">{titleOf(props.ask)}</span>
            <Behind n={behind()} />
          </span>
          <Show when={gist() || behind() > 0}>
            <span class="gl-s" dir="auto">
              <Behind n={behind()} /> {gist()}
            </span>
          </Show>
        </span>
      </button>
      <Show
        when={ready()}
        fallback={
          <button type="button" class="btn gl-do" aria-label={t("home.glance.review", { title: titleOf(props.ask) })} onClick={() => openAsk(id(), { project: m.projectOf(props.ask) || null })}>
            {t("common.review")}
          </button>
        }
      >
        {(r) => (
          <button type="button" class="btn gl-do" data-hold="" data-long={r().says[0]!.length > 12 || r().says.length > 1 ? "" : undefined} aria-label={t("common.kit.pair", { what: r().label, value: titleOf(props.ask) })} disabled={answering().has(id())} onClick={press}>
            <span class="one" dir="auto">{r().says[0]}</span>
            <Show when={r().says.length > 1}>
              <span class="gl-x num">
                <bdi>+{r().says.length - 1}</bdi>
              </span>
            </Show>
          </button>
        )}
      </Show>
    </li>
  );
}

/** What waits on the member here (`project`), or anywhere: work held up by an answer first, as the Inbox orders it. */
export function WaitingOnYou(props: { project: string | null; most?: number }): JSX.Element {
  const m = useModel();
  // The toast after an answer says which thread and project the ask was of, as it does from the Inbox.
  nameAsksWith(m);
  const asks = createMemo(() => {
    const mine = m.asks().filter((a) => !fromChannel(m.askThreads().get(str(a.thread))) && (!props.project || m.projectOf(a) === props.project));
    return groupsOf(mine).flatMap((g) => g.asks);
  });
  const shown = createMemo(() => asks().slice(0, props.most ?? 3));
  // Each shown row's place and what its button says: a row whose either changed (the one above it answered and gone,
  // a new ask landed, another answer) is held a moment before its press counts, and every row of a list just drawn.
  let placed: Map<string, string> | null = null;
  createEffect(
    () => new Map(shown().map((a, i) => [str(a.id), rowSignature(i, oneTapOf(a)?.says.join("\u0001") ?? t("common.review"))])),
    (now) => {
      const keys = shiftedRows(placed, now);
      placed = now;
      if (keys.length) moved(keys);
    },
  );
  return (
    <Show when={asks().length}>
      <Part id="gl-you" name={t("home.glance.waitingOnYou")} more={t("common.inbox")} onMore={() => go({ project: props.project, screen: { kind: "needs" } })}>
        <ul class="gl-l">
          <For each={shown()} keyed={(a) => str(a.id)}>
            {(a) => <AskLine ask={a()} everywhere={!props.project} />}
          </For>
        </ul>
      </Part>
    </Show>
  );
}

function WorkLine(props: { thread: Row; everywhere: boolean }): JSX.Element {
  const role = useRow("role", () => str(props.thread.role) || null);
  const who = () => cap(str(role()?.name)) || (props.thread.project ? "Hive" : "");
  const line = () => doing(props.thread);
  return (
    <li class="gl-r">
      <button type="button" class="gl-o" onClick={() => openThread(str(props.thread.id), str(props.thread.project) || null)}>
        <Show when={props.everywhere}>
          <Mark project={str(props.thread.project) || null} />
        </Show>
        <span class="gl-w">
          <span class="gl-t" dir="auto">{threadTitle(props.thread.title)}</span>
          <Show when={line()}>
            <span class="gl-s" dir="auto">{line()}</span>
          </Show>
        </span>
        <span class="gl-e" dir="auto">{who()}</span>
        <span class="gl-a num">
          <bdi>{shortAgo(Number(props.thread.running_since) || null, now())}</bdi>
        </span>
      </button>
    </li>
  );
}

/** The threads at work now, the longest running first, each with the last thing it said it was doing. */
export function WorkingNow(props: { project: string | null; most?: number }): JSX.Element {
  const rows = useRows("thread", () => ({ kind: "thread", where: { state: "running", ...(props.project ? { project: props.project } : {}) } }));
  const working = createMemo(() => atWork(rows()));
  // Home's part is every project's work, so its Queue opens on all of them, never on Home's own alone.
  const toQueue = () => {
    if (!props.project) setEverywhere(true);
    go({ project: props.project, screen: { kind: "queue" } });
  };
  return (
    <Show when={working().length}>
      <Part id="gl-now" name={t("home.glance.workingNow")} more={t("common.queue")} onMore={toQueue}>
        <ul class="gl-l">
          <For each={working().slice(0, props.most ?? 4)} keyed={(row) => str(row.id)}>
            {(row) => <WorkLine thread={row()} everywhere={!props.project} />}
          </For>
        </ul>
      </Part>
    </Show>
  );
}

function NoticeLine(props: { notice: Row; project: string; everywhere: boolean }): JSX.Element {
  const words = createMemo(() => noticePreviewParts(str(props.notice.text)));
  const project = () => props.project || null;
  const from = () => (props.notice.from ?? {}) as Row;
  const thread = useRow("thread", () => str(from().thread) || null);
  const role = useRow("role", () => str(thread()?.role) || null);
  const who = () => (props.everywhere ? "" : cap(str(role()?.name)) || (from().kind === "thread" ? "Hive" : ""));
  return (
    <li class="gl-r">
      <button type="button" class="gl-o" onClick={() => go({ project: project(), screen: { kind: "needs", notice: str(props.notice.id) } })}>
        <Show when={props.everywhere}>
          <Mark project={project()} />
        </Show>
        <span class="gl-w">
          <span class="gl-t" dir="auto">{cap(words().title)}</span>
          <Show when={words().preview}>
            <span class="gl-s" dir="auto">{words().preview}</span>
          </Show>
        </span>
        <Show when={who()}>
          <span class="gl-e" dir="auto">{who()}</span>
        </Show>
        <span class="gl-a num">
          <bdi>{shortAgo(Number(props.notice.at), now())}</bdi>
        </span>
      </button>
    </li>
  );
}

/** What was told and asks nothing, newest first: the Inbox's notices. */
export function Notices(props: { project: string | null; most?: number }): JSX.Element {
  const rows = useRows("notice", () => ({ kind: "notice", order: [{ field: "at", desc: true }] }));
  // Each notice's project as the Inbox files it: the one it names, else its thread's (`noticeProject.ts`).
  const { projectOf } = useNoticeProject(rows);
  const told = createMemo(() => rows().filter((n) => listedNotice(n) && !heldNotices().has(str(n.id)) && (!props.project || projectOf(n) === props.project)));
  return (
    <Show when={told().length}>
      <Part id="gl-told" name={t("common.notices")} more={t("common.inbox")} onMore={() => go({ project: props.project, screen: { kind: "needs" } })}>
        <ul class="gl-l">
          <For each={told().slice(0, props.most ?? 3)} keyed={(n) => str(n.id)}>
            {(n) => <NoticeLine notice={n()} project={projectOf(n())} everywhere={!props.project} />}
          </For>
        </ul>
      </Part>
    </Show>
  );
}
