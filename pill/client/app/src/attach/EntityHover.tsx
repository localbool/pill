// One hover card for every entity chip in the app (`[data-entity][data-kind]`:
// a sent message's chips, a reference bar's, and the chips an agent's words
// are marked with), mounted once: a pause on a chip with a mouse or a pen, or
// keyboard focus on one, shows a short overview of what it names. A task: where
// it stands, who has it, what it waits on. A thread: its kind, its live state,
// when it last spoke and what. An outcome: its tasks by where they stand. And a
// project's, an ask's, a notice's, a wiki page's, a page's, a routine's, a
// board post's and a View's few facts. Drawn at once from the device's own rows, the hub's answer
// (`entities.resolve`, asked as the pointer arrives) filling in what they lack.
// A tap never opens it: on a touch screen a chip opens what it names.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { HoverCard, HoverCardContent, createHoverCardController } from "@ui-sdk/solid/hover-card";
import type { Row } from "@pill/sync";
import { place } from "../route";
import { useModel } from "../model";
import { modelWords } from "../thread/Thread";
import { status, useRow, warm } from "../sync";
import { Ic, Pg, ProjectIcon, harnessName, now, str } from "../ui";
import { entityDetail, entityOf, entityOfRow, namedByRow, resolveEntityDetail, titleNow, viewSymbol } from "./entities";
import { noticeSheetParts } from "../asks/mobileInbox";
import { rowKindOf } from "./entityIds";
import { viewRefOffered } from "./viewRef";
import { RefIcon } from "./RefMark";
import { ownIconOf } from "../views/model";
import { closeTip, onTip, tipInside } from "../kit/tooltip";
import type { Entity } from "./entityIds";
import {
  KIND_LABEL,
  NO_COUNTS,
  THREAD_LOOK,
  TASK_LOOK,
  agoWords,
  askStateLabel,
  capName,
  cleanWords,
  countCells,
  dayWords,
  fullTime,
  lastAt,
  noticeStateLabel,
  outcomeStateLabel,
  projectStateLabel,
  routineStateLabel,
  taskStatusOf,
  threadKindLabel,
  threadKindOf,
  threadLive,
  viewStateLabel,
  wikiStateLabel,
} from "./entityMeta";
import type { OutcomeCounts, StateLook } from "./entityMeta";
import { scheduleWords } from "../runs/scheduleWords";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";
import type { Key } from "../i18n/types";

/** What the card is open on: the chip, by its kind and id. */
interface Target {
  kind: string;
  id: string;
  el: HTMLElement;
}

/** How long a pause opens the card, from closed; moving straight to another chip while open; leaving closes it. */
const OPEN_MS = 260;
const SWITCH_MS = 80;
const CLOSE_MS = 160;
const FOCUS_MS = 320;
/** How long a pause on a chip asks the hub for its card, ahead of opening: a pointer sweeping past chips asks nothing. */
const PREFETCH_MS = 120;

const CHIP = "[data-entity][data-kind]";

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const words = (text: unknown) => cleanWords(str(text), (id) => titleNow(id));

/** The kind as the rows spell it: a reference's `task` is an item. */
const rowKind = (kind: string) => (kind === "task" ? "item" : kind);

export function EntityHoverHost(): JSX.Element {
  const card = createHoverCardController<Target>();
  // What the card shows, held here: its rows are watched under this host, never inside the card's render function,
  // which runs where nothing it watches would wake it.
  const [shown, setShown] = createSignal<Target | null>(null, { ownedWrite: true });
  let current: Target | null = null;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let asking: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;
  let pending: HTMLElement | null = null;
  let held: HTMLElement | null = null;
  /** The card's element while it is drawn. */
  const card$ = (): HTMLElement | null => (held?.isConnected ? held : (held = document.querySelector<HTMLElement>('[data-slot="hover-card-content"].ehc')));
  const stopOpening = () => {
    clearTimeout(opening);
    opening = undefined;
    clearTimeout(asking);
    asking = undefined;
    pending = null;
  };
  const stopClosing = () => {
    clearTimeout(closing);
    closing = undefined;
  };
  const close = () => {
    stopOpening();
    stopClosing();
    if (card.isOpen()) card.close();
    current = null;
  };
  const chipOf = (t: EventTarget | null): HTMLElement | null => {
    const el = (t as Element | null)?.closest?.<HTMLElement>(CHIP) ?? null;
    // A chip inside the card itself (none today) never opens another over it.
    if (!el || card$()?.contains(el) || !el.dataset.entity) return null;
    // Nor does a View's, on a hub that takes no reference to one.
    return el.dataset.kind === "view" && !viewRefOffered() ? null : el;
  };
  const show = (el: HTMLElement, after: number) => {
    stopOpening();
    stopClosing();
    const target: Target = { kind: rowKind(el.dataset.kind!), id: el.dataset.entity!, el };
    pending = el;
    // Asked once the pointer pauses, ahead of the card: the answer is usually here before it opens, so nothing moves
    // once it has. A kept answer the chip's own live state has moved past is asked again.
    asking = setTimeout(() => {
      asking = undefined;
      const kept = entityDetail(target.id);
      const stale = !!kept && !!el.dataset.state && !!kept.task_status && kept.task_status !== el.dataset.state;
      void resolveEntityDetail(target.id, Date.now(), stale);
      if (target.kind === "thread") warm(target.id);
    }, Math.min(PREFETCH_MS, after));
    opening = setTimeout(() => {
      opening = undefined;
      pending = null;
      if (!el.isConnected) return;
      current = target;
      const r = el.getBoundingClientRect();
      at = { x: r.left, y: r.top };
      setShown(target);
      // One hover surface at a time: the card takes the place of a tooltip, and a tooltip of the card (`onTip`, below).
      closeTip();
      void card.open({ payload: target, anchor: el });
    }, after);
  };
  const leave = () => {
    stopOpening();
    if (!card.isOpen()) return;
    stopClosing();
    closing = setTimeout(close, CLOSE_MS);
  };

  const onOver = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    if (card$()?.contains(e.target as Node)) {
      stopClosing();
      return;
    }
    const el = chipOf(e.target);
    if (!el) {
      // Its chip was redrawn under the pointer (a sent message, as the hub's copy lands): no `pointerout` ever came from
      // it, so the pointer resting on anything else is what says it left.
      if (current && !current.el.isConnected && !closing) leave();
      return;
    }
    // On an icon control of its own in the chip, which says what it does (`kit/tooltip.ts`), not on what the chip names.
    if (tipInside(e.target, el)) return leave();
    if (current?.el === el && card.isOpen()) {
      stopClosing();
      return;
    }
    if (opening && pending === el) return;
    show(el, card.isOpen() ? SWITCH_MS : OPEN_MS);
  };
  const onOut = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const from = chipOf(e.target);
    const to = e.relatedTarget as Node | null;
    if (from) {
      if (to && from.contains(to)) return;
      if (to && card$()?.contains(to)) return;
      leave();
      return;
    }
    if (card$()?.contains(e.target as Node) && !(to && (card$()!.contains(to) || current?.el.contains(to)))) leave();
  };
  // A press anywhere (the chip's own opens what it names) closes the card at once, and a pending one never opens.
  const onDown = (e: PointerEvent) => {
    if (card$()?.contains(e.target as Node)) return;
    close();
  };
  const onFocusIn = (e: FocusEvent) => {
    const el = chipOf(e.target);
    if (!el) {
      // Focus gone anywhere else (a dialog a shortcut opened, a field): the card closes, so it never keeps Escape from
      // what has the focus now.
      if ((card.isOpen() || opening) && !card$()?.contains(e.target as Node) && !current?.el.contains(e.target as Node)) close();
      return;
    }
    // Only keyboard focus: a click focuses a chip too.
    const keyboard = document.documentElement.dataset.kbd === "1" || el.matches(":focus-visible");
    if (keyboard) show(el, FOCUS_MS);
  };
  const onFocusOut = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && (card$()?.contains(to) || current?.el.contains(to))) return;
    if (chipOf(e.target) || card$()?.contains(e.target as Node)) close();
  };
  // Escape closes the card first, and only the card: a chip inside a sheet or a dialog keeps it open.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (card.isOpen()) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (opening) close();
  };
  // A card never drifts from a chip scrolled away: a scroll of anything holding the chip that moves it closes it.
  let at: { x: number; y: number } | null = null;
  const onScroll = (e: Event) => {
    if (!card.isOpen() || !current) return;
    const t = e.target;
    if (!(t === document || (t instanceof Node && t.contains(current.el)))) return;
    const r = current.el.getBoundingClientRect();
    if (!at || Math.abs(r.top - at.y) > 2 || Math.abs(r.left - at.x) > 2) close();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("blur", close);
  }
  // A tooltip on anything but the card's own words (a time's, in full).
  const offTip = onTip((el) => void (!card$()?.contains(el) && close()));
  // Said in the body, not from `onSettled`, which never runs for an owner dropped before it settles.
  onCleanup(() => {
    close();
    offTip();
    document.removeEventListener("pointerover", onOver);
    document.removeEventListener("pointerout", onOut);
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("blur", close);
  });
  // Going anywhere closes it.
  createEffect(
    () => JSON.stringify(place()),
    () => close(),
  );

  return (
    <HoverCard controller={card} onOpenChange={(open: boolean) => void (!open && (current = null))}>
      <HoverCardContent<Target>
        class="ehc"
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        onPointerEnter={(e: PointerEvent) => e.pointerType !== "touch" && stopClosing()}
        onPointerLeave={(e: PointerEvent) => {
          if (e.pointerType === "touch") return;
          const to = e.relatedTarget as Node | null;
          if (to && current?.el.contains(to)) return;
          leave();
        }}
      >
        <Show when={shown()} keyed>
          {(t) => <CardBody kind={t.kind} id={t.id} />}
        </Show>
      </HoverCardContent>
    </HoverCard>
  );
}

/** The card's insides, by what it names. */
function CardBody(props: { kind: string; id: string }): JSX.Element {
  const detail = () => entityDetail(props.id) ?? null;
  const known = () => entityOf(props.id) ?? null;
  return (
    <div class="ehb" data-kind={props.kind}>
      <Switch fallback={<Plain kind={props.kind} id={props.id} detail={detail()} known={known()} />}>
        <Match when={props.kind === "item"}>
          <TaskCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "thread"}>
          <ThreadCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "outcome"}>
          <OutcomeCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "project"}>
          <ProjectCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "ask"}>
          <AskCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "notice"}>
          <NoticeCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "wiki"}>
          <WikiCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "routine"}>
          <RoutineCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "board_post"}>
          <BoardCard id={props.id} detail={detail()} known={known()} />
        </Match>
        <Match when={props.kind === "view"}>
          <Show when={viewRefOffered()}>
            <ViewCard id={props.id} detail={detail()} known={known()} />
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

type Known = { id: string; detail: Entity | null; known: Entity | null };

/** A state's mark: the ring of something running now, else its icon. */
function Mark(props: { look: StateLook }): JSX.Element {
  return (
    <Show when={props.look.icon !== null} fallback={<span class="run mv" aria-hidden="true"><i /></span>}>
      <Ic i={props.look.icon!} class="ic s" />
    </Show>
  );
}

/** The card's first line: what it is, the project it is in, and where it stands. */
function Head(props: { kind: string; project?: string | null; projectRow?: Row | null; home?: boolean; state?: { label: string; tone: string; look?: StateLook } | null }): JSX.Element {
  return (
    <div class="ehh">
      <span class="ehk">{props.kind}</span>
      <Show when={props.project}>
        <span class="ehp">
          <Show when={props.projectRow}>{(p) => <ProjectIcon name={str(p().name)} icon={p().icon} class="s" />}</Show>
          <Show when={props.home && !props.projectRow}>
            <Ic i="i-home" class="ic" />
          </Show>
          <span class="ehpn">{props.project}</span>
        </span>
      </Show>
      <Show when={props.state?.label}>
        <span class="ehs" data-tone={props.state!.tone}>
          <Show when={props.state!.look}>{(l) => <Mark look={l()} />}</Show>
          {props.state!.label}
        </span>
      </Show>
    </div>
  );
}

/** A labelled fact, on its own row. */
function Fact(props: { label: string; children: JSX.Element; title?: string }): JSX.Element {
  return (
    <div class="ehf">
      <dt>{props.label}</dt>
      <dd title={props.title}>{props.children}</dd>
    </div>
  );
}

/** A time in words, its full moment on hover: "Just now" where it opens the fact, as pages and lists say it. */
function When(props: { at: number; prefix?: string }): JSX.Element {
  const said = () => {
    const words = agoWords(props.at, now());
    return props.prefix ? words : words.replace(/^just/, "Just");
  };
  return (
    <time datetime={new Date(props.at).toISOString()} title={fullTime(props.at)}>
      {props.prefix ? `${props.prefix} ` : ""}
      {said()}
    </time>
  );
}

/** The project an entity is in: its row on the device, else the name the hub gave. */
function useProject(id: () => string | null | undefined, fallbackName: () => string | null | undefined) {
  const row = useRow("project", () => id() || null);
  return { row, name: () => str(row()?.name) || str(fallbackName()) || null };
}

/** No one has it, as the hub says it too: never drawn. */
const NOBODY = "Nobody";

function TaskCard(props: Known): JSX.Element {
  const row = useRow("item", () => props.id);
  const me = () => status()?.member ?? null;
  const st = createMemo(() => taskStatusOf(row(), props.detail ?? props.known, me()));
  const look = () => (st() ? TASK_LOOK[st()!] : null);
  const project = useProject(
    () => str(row()?.project) || props.detail?.project || props.known?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const claim = () => (row()?.claim ?? null) as Row | null;
  const claimer = useRow("thread", () => str(claim()?.thread) || null);
  const holder = () => (row()?.holder ?? null) as Row | null;
  const role = useRow("role", () => str(claimer()?.role) || str(holder()?.role) || null);
  const outcome = useRow("outcome", () => str(row()?.outcome) || null);
  const firstWait = () => (((row()?.waits_on as Row[] | undefined) ?? []).find((w) => !w.resolved)?.on ?? null) as Row | null;
  const waited = useRow("item", () => (firstWait()?.kind === "item" ? str(firstWait()!.item) : null));
  const title = () => str(row()?.title) || props.detail?.title || props.known?.title || t("threadBoot.entity.kind.task");
  // Who has it: from the row while the device holds it (it is live), else as the hub said.
  const holderWords = () => {
    const h = holder();
    if (!h) return words(props.detail?.holder);
    if (h.kind === "member") return h.member === me() || !me() ? t("thread.entity.card.you") : words(props.detail?.holder) || t("thread.entity.card.aMember");
    if (h.kind === "agent") return capName(str(role()?.name)) || words(props.detail?.holder) || (h.role ? t("thread.entity.card.anAgent") : t("thread.entity.card.anyAgent"));
    if (h.kind === "outside") return words(h.who);
    if (h.kind === "system") return words(h.name);
    return NOBODY;
  };
  const harness = () => str(claimer()?.harness) || props.detail?.harness || "";
  const working = () => (claimer() ? str(claimer()!.state) : str(props.detail?.claim_state));
  const waitWords = () => {
    const w = firstWait();
    if (w?.kind === "item" && waited()) return words(waited()!.title);
    if (w?.kind === "time" && n(w.at)) return t("thread.entity.card.until", { day: dayWords(n(w.at), now()) });
    if (!w && holder()?.kind === "time" && n(holder()!.until)) return t("thread.entity.card.until", { day: dayWords(n(holder()!.until), now()) });
    const said = words(props.detail?.wait_summary);
    if (said === "A date" && props.detail?.wait_at) return t("thread.entity.card.until", { day: dayWords(props.detail.wait_at, now()) });
    return said || (w?.kind === "hold" ? t("thread.entity.card.aHold") : w?.kind === "capacity" ? t("thread.entity.card.aFreePlace") : "");
  };
  const stuckWords = () => words(((row()?.stuck ?? null) as Row | null)?.reason) || words(props.detail?.wait_summary);
  const proof = () => {
    const p = (row()?.proof ?? null) as Row | null;
    const what = (p?.what ?? null) as Row | null;
    if (st() === "dropped") return words(row()?.drop_note) || words(props.detail?.proof_summary);
    return (what?.kind === "manual" ? words(what.note) : "") || words(props.detail?.proof_summary);
  };
  const closedAt = () => n(((row()?.proof ?? null) as Row | null)?.at) || n(props.detail?.closed_at);
  const outcomeTitle = () => str(outcome()?.title) || props.detail?.outcome_title || "";
  const behind = () => n(row()?.behind) || n(props.detail?.behind);
  const repo = () => str(row()?.repo) || props.detail?.repo || "";
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.task")} project={project.name()} projectRow={project.row()} state={look() ? { label: look()!.label, tone: look()!.tone, look: look()! } : null} />
      <p class="eht ehl3">{title()}</p>
      <dl class="ehd">
        <Show when={holderWords() && holderWords() !== NOBODY && st() !== "closed" && st() !== "dropped"}>
          <Fact label={st() === "in_progress" ? t("thread.entity.card.workedOnBy") : t("thread.entity.card.heldBy")}>
            <span class="ehw">
              <Show when={harness()}>
                <Pg harness={harness()} />
              </Show>
              <span>{holderWords()}</span>
              <Show when={st() === "in_progress" && working() === "running"}>
                <span class="ehq">{t("thread.entity.card.runningNow")}</span>
              </Show>
            </span>
          </Fact>
        </Show>
        <Show when={st() === "stuck" && stuckWords()}>
          <Fact label={t("thread.entity.card.stuckOn")}>{stuckWords()}</Fact>
        </Show>
        <Show when={st() === "waiting" && waitWords()}>
          <Fact label={t("thread.entity.card.waitingOn")}>{waitWords()}</Fact>
        </Show>
        <Show when={(st() === "closed" || st() === "dropped") && closedAt()}>
          <Fact label={st() === "closed" ? t("thread.entity.card.closed") : t("thread.entity.card.dropped")}>
            <When at={closedAt()} />
          </Fact>
        </Show>
        <Show when={(st() === "closed" || st() === "dropped") && proof()}>
          <Fact label={st() === "closed" ? t("thread.entity.card.proof") : t("thread.entity.card.why")}>
            <span class="ehl2">{proof()}</span>
          </Fact>
        </Show>
        <Show when={outcomeTitle()}>
          <Fact label={t("threadBoot.entity.kind.outcome")}>{outcomeTitle()}</Fact>
        </Show>
        <Show when={repo()}>
          <Fact label={t("thread.entity.card.repo")}>
            <code>{repo()}</code>
          </Fact>
        </Show>
        <Show when={behind() > 0 && st() !== "closed" && st() !== "dropped"}>
          <Fact label={t("thread.entity.card.behind")}>
            <span class="num">{behind() === 1 ? t("thread.entity.card.tasksBehind.one") : t("thread.entity.card.tasksBehind.many", { n: String(behind()) })}</span>
          </Fact>
        </Show>
      </dl>
    </>
  );
}

function ThreadCard(props: Known): JSX.Element {
  const row = useRow("thread", () => props.id);
  const role = useRow("role", () => str(row()?.role) || null);
  const project = useProject(
    () => str(row()?.project) || props.detail?.project || props.known?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const kind = () => (row() ? threadKindOf(row()!, role()) : (props.detail?.thread_kind as "discussion" | "worker" | "thread" | undefined) ?? "thread");
  const roleName = () => str(role()?.name) || str(props.detail?.role_name);
  const state = () => (row() ? str(row()!.state) : str(props.detail?.state ?? props.known?.state));
  const live = () => threadLive(state(), !!props.detail?.needs_you);
  const look = () => THREAD_LOOK[live()];
  const at = () => (row() ? lastAt(row()!) : n(props.detail?.last_at));
  const since = () => n(row()?.running_since) || n(props.detail?.running_since);
  const harness = () => str(row()?.harness) || str(props.detail?.harness);
  const models = useModel();
  // A model as a person reads it (`Claude Opus 5.5`), never its raw id.
  const model = () => modelWords(str(row()?.model) || str(props.detail?.model), models.models());
  const line = () => words(row() ? row()!.last_line : props.detail?.last_line);
  const title = () => str(row()?.title) || props.detail?.title || props.known?.title || t("threadBoot.attach.newThread");
  return (
    <>
      <Head kind={threadKindLabel(kind(), roleName())} project={project.name()} projectRow={project.row()} state={{ label: look().label, tone: look().tone, look: look() }} />
      <p class="eht ehl2">{title()}</p>
      <dl class="ehd">
        <Fact label={live() === "running" ? t("thread.entity.card.started") : t("thread.entity.card.lastMessage")}>
          <Switch fallback={<span class="ehq">{t("thread.entity.card.noMessages")}</span>}>
            <Match when={live() === "running" && since()}>
              <When at={since()} />
            </Match>
            <Match when={live() === "running"}>{t("thread.entity.card.now")}</Match>
            <Match when={at()}>
              <When at={at()} />
            </Match>
          </Switch>
        </Fact>
        <Show when={harness() || model() || roleName()}>
          <Fact label={t("thread.entity.card.runsOn")}>
            <span class="ehw">
              <Show when={harness()}>
                <Pg harness={harness()} />
              </Show>
              <span>{model() || harnessName(harness()) || capName(roleName())}</span>
            </span>
          </Fact>
        </Show>
      </dl>
      <Show when={line()}>
        <p class="ehx ehl2">{line()}</p>
      </Show>
    </>
  );
}

/** What an outcome's and a project's card count, drawn before their numbers are here. */
const COUNTED = ["threadBoot.entity.state.inProgress", "threadBoot.entity.state.queued", "threadBoot.entity.state.waiting", "threadBoot.entity.state.stuck", "threadBoot.entity.state.closed"] as const satisfies readonly Key[];
const OPEN_WORK = ["thread.entity.card.openOutcomes", "thread.entity.card.running", "thread.entity.card.inbox"] as const satisfies readonly Key[];

function Counts(props: { counts: OutcomeCounts | null }): JSX.Element {
  const cells = () => (props.counts ? countCells(props.counts) : null);
  return (
    <Show when={cells()} fallback={<ul class="ehn num" aria-hidden="true" data-waiting>{COUNTED.map((l) => <li><b>&nbsp;</b><span>{t(l)}</span></li>)}</ul>}>
      {(c) => (
        <Show when={c().length} fallback={<p class="ehq">{t("thread.entity.card.noTasks")}</p>}>
          <ul class="ehn num" aria-label={t("thread.entity.card.tasks")}>
            <For each={c()}>
              {(cell) => (
                <li data-key={cell.key} data-strong={cell.strong ? "" : undefined}>
                  <b>{cell.value.toLocaleString("en-US")}</b>
                  <span>{cell.label}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      )}
    </Show>
  );
}

function OutcomeCard(props: Known): JSX.Element {
  const row = useRow("outcome", () => props.id);
  const project = useProject(
    () => str(row()?.project) || props.detail?.project || props.known?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const stateWord = () => str(row()?.state) || str(props.detail?.state ?? props.known?.state);
  const state = () => outcomeStateLabel(stateWord());
  const counts = (): OutcomeCounts | null => {
    const c = props.detail?.counts;
    return c ? { ...NO_COUNTS, ...(c as Partial<OutcomeCounts>) } : null;
  };
  const statement = () => words(((row()?.statement ?? null) as Row | null)?.text) || words(props.detail?.statement);
  const title = () => str(row()?.title) || props.detail?.title || props.known?.title || t("threadBoot.entity.kind.outcome");
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.outcome")} project={project.name()} projectRow={project.row()} state={state() ? { label: state(), tone: stateWord() === "done" ? "done" : "muted" } : null} />
      <p class="eht ehl2">{title()}</p>
      <Counts counts={counts()} />
      <Show when={statement()}>
        <p class="ehx ehl2">{statement()}</p>
      </Show>
    </>
  );
}

function ProjectCard(props: Known): JSX.Element {
  const row = useRow("project", () => props.id);
  const name = () => str(row()?.name) || props.detail?.title || props.known?.title || t("threadBoot.entity.kind.project");
  const stateWord = () => str(row()?.state) || str(props.detail?.state ?? props.known?.state);
  const state = () => projectStateLabel(stateWord());
  const c = () => props.detail?.counts ?? null;
  const cells = () => {
    const x = c();
    if (!x) return null;
    return [
      { label: OPEN_WORK[0], value: n(x.outcomes_open) },
      { label: OPEN_WORK[1], value: n(x.threads_running) },
      { label: OPEN_WORK[2], value: n(x.asks_open) },
    ];
  };
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.project")} state={state() ? { label: state(), tone: stateWord() === "active" ? "muted" : "done" } : null} />
      <p class="eht ehl2 ehpt">
        <ProjectIcon name={name()} icon={row()?.icon} class="s" />
        <span>{name()}</span>
      </p>
      <Show when={cells()} fallback={<ul class="ehn num" aria-hidden="true" data-waiting>{OPEN_WORK.map((l) => <li><b>&nbsp;</b><span>{t(l)}</span></li>)}</ul>}>
        {(cs) => (
          <ul class="ehn num" aria-label={t("thread.entity.card.openWork")}>
            <For each={cs()}>
              {(cell) => (
                <li data-strong={cell.label === OPEN_WORK[2] && cell.value > 0 ? "" : undefined}>
                  <b>{cell.value.toLocaleString("en-US")}</b>
                  <span>{t(cell.label)}</span>
                </li>
              )}
            </For>
          </ul>
        )}
      </Show>
    </>
  );
}

function AskCard(props: Known): JSX.Element {
  const row = useRow("ask", () => props.id);
  const project = useProject(
    () => str(row()?.project) || props.detail?.project || props.known?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const stateWord = () => str(row()?.state) || str(props.detail?.state ?? props.known?.state);
  const state = () => askStateLabel(stateWord());
  const summary = () => words(props.detail?.summary) || words(((row()?.brief ?? null) as Row | null)?.context) || words(row()?.context);
  const at = () => n(((row()?.raised ?? null) as Row | null)?.at) || n(props.detail?.created_at);
  const answered = () => n(props.detail?.answered_at);
  const title = () => str(row()?.title) || props.detail?.title || props.known?.title || t("threadBoot.entity.kind.ask");
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.ask")} project={project.name()} projectRow={project.row()} state={state() ? { label: state(), tone: stateWord() === "open" ? "attention" : "done", look: stateWord() === "open" ? THREAD_LOOK.needs : undefined } : null} />
      <p class="eht ehl2">{title()}</p>
      <Show when={summary()}>
        <p class="ehx ehl2">{summary()}</p>
      </Show>
      <dl class="ehd">
        <Show when={answered()}>
          <Fact label={t("thread.entity.card.answered")}>
            <When at={answered()} />
          </Fact>
        </Show>
        <Show when={!answered() && at()}>
          <Fact label={t("thread.entity.card.asked")}>
            <When at={at()} />
          </Fact>
        </Show>
      </dl>
    </>
  );
}

function NoticeCard(props: Known): JSX.Element {
  const row = useRow("notice", () => props.id);
  const d = () => props.detail ?? props.known;
  const poster = useRow("thread", () => str(((row()?.from ?? null) as Row | null)?.thread) || null);
  const about = useRow("thread", () => str(row()?.thread) || null);
  // As the Inbox files it (`noticeProject.ts`): its own project, else that of who posted it, else (no thread did) of the one
  // it is about.
  const filedBy = () => (str(((row()?.from ?? null) as Row | null)?.thread) ? poster() : about());
  const project = useProject(
    () => str(row()?.project) || str(filedBy()?.project) || d()?.project,
    () => d()?.project_name,
  );
  const parts = createMemo(() => (row() ? noticeSheetParts(str(row()!.text)) : null));
  const stateWord = () => (row() ? (row()!.past ? "dismissed" : "active") : str(d()?.state));
  const title = () => parts()?.title || d()?.title || t("threadBoot.entity.kind.notice");
  const summary = () => words(parts() ? parts()!.body : props.detail?.summary);
  const thread = () => words((about() ?? poster())?.title) || words(props.detail?.thread_title);
  const at = () => n(row()?.at) || n(props.detail?.created_at);
  const files = () => n(row()?.pinned_deliverables_count) || n(props.detail?.deliverables_count);
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.notice")} project={project.name()} projectRow={project.row()} state={noticeStateLabel(stateWord()) ? { label: noticeStateLabel(stateWord()), tone: "done" } : null} />
      <p class="eht ehl2">{title()}</p>
      <Show when={summary()}>
        <p class="ehx ehl2">{summary()}</p>
      </Show>
      <dl class="ehd">
        <Show when={props.detail?.author}>
          <Fact label={t("thread.entity.card.from")}>{props.detail!.author}</Fact>
        </Show>
        <Show when={thread()}>
          <Fact label={t("threadBoot.entity.kind.thread")}>{thread()}</Fact>
        </Show>
        <Show when={at()}>
          <Fact label={t("thread.entity.card.sent")}>
            <When at={at()} />
          </Fact>
        </Show>
        <Show when={files() > 0}>
          <Fact label={t("thread.entity.card.deliverables")}>
            <span class="num">{files()}</span>
          </Fact>
        </Show>
      </dl>
    </>
  );
}

function WikiCard(props: Known): JSX.Element {
  const watched = useRow(rowKindOf("wiki"), () => props.id);
  // A contact's doc is never a chip's, whatever the copy holds of it.
  const row = () => (watched() && namedByRow("wiki", watched()!) ? watched() : null);
  const project = useProject(
    () => str(row()?.project) || props.detail?.project || props.known?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const fresh = () =>
    row()
      ? { pinned: !!row()!.pinned, stale: !!row()!.stale_reason, needs_review: !!row()!.needs_review, version: n(row()!.version) }
      : { pinned: props.detail?.pinned, stale: props.detail?.stale, needs_review: props.detail?.needs_review, version: props.detail?.version };
  const state = () => wikiStateLabel(fresh());
  const summary = () => words(row()?.summary) || words(props.detail?.summary);
  const updated = () => n(row()?.updated_at) || n(props.detail?.updated_at);
  const title = () => str(row()?.title) || props.detail?.title || props.known?.title || t("threadBoot.entity.wikiDoc");
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.wiki")} project={project.name()} projectRow={project.row()} state={state() ? { label: state(), tone: fresh().stale || fresh().needs_review ? "attention" : "muted" } : null} />
      <p class="eht ehl2">{title()}</p>
      <Show when={summary()}>
        <p class="ehx ehl2">{summary()}</p>
      </Show>
      <Show when={updated()}>
        <dl class="ehd">
          <Fact label={t("thread.entity.card.updated")}>
            <When at={updated()} />
          </Fact>
        </dl>
      </Show>
    </>
  );
}

function RoutineCard(props: Known): JSX.Element {
  const row = useRow("routine", () => props.id);
  const projectId = () => str(((row()?.scope ?? null) as Row | null)?.project) || props.detail?.project || props.known?.project;
  const project = useProject(projectId, () => props.detail?.project_name ?? props.known?.project_name);
  const stateWord = () => str(row()?.state) || str(props.detail?.state ?? props.known?.state);
  const state = () => routineStateLabel(stateWord());
  const schedule = () => (row() ? scheduleWords(row()!.when as Row) : "") || words(props.detail?.schedule_summary);
  const last = () => n(row()?.last_started) || n(props.detail?.last_run_at);
  const running = () => !!row()?.running || !!props.detail?.running;
  const title = () => str(row()?.name) || props.detail?.title || props.known?.title || t("threadBoot.entity.kind.routine");
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.routine")} project={project.name() ?? t("thread.entity.card.workspace")} projectRow={project.row()} state={running() ? { label: t("thread.entity.card.running"), tone: "active", look: THREAD_LOOK.running } : state() ? { label: state(), tone: stateWord() === "on" ? "muted" : "done" } : null} />
      <p class="eht ehl2">{title()}</p>
      <dl class="ehd">
        <Show when={schedule()}>
          <Fact label={t("thread.entity.card.runs")}>{schedule()}</Fact>
        </Show>
        <Fact label={t("thread.entity.card.lastRun")}>
          <Show when={last()} fallback={<span class="ehq">{t("thread.entity.card.notYet")}</span>}>
            <When at={last()} />
          </Show>
        </Fact>
      </dl>
    </>
  );
}

/** A board task's states as the board says them (`board/words.ts`, `TASK_WORDS`). */
const BOARD_TASK = {
  waiting: "threadBoot.entity.state.waiting",
  ready: "thread.entity.state.ready",
  claimed: "thread.entity.state.claimed",
  blocked: "thread.entity.state.held",
  completed: "threadBoot.entity.state.done",
  failed: "thread.entity.state.failed",
  canceled: "thread.entity.state.canceled",
} as const satisfies Record<string, Key>;

function BoardCard(props: Known): JSX.Element {
  const d = () => props.detail ?? props.known;
  const project = useProject(() => d()?.project, () => d()?.project_name);
  // A board post's title starts with its number (`#12 ...`): the number goes in the head, the words stay the title.
  const title = () => str(d()?.title).replace(/^#\d+\s*/, "") || t("threadBoot.entity.boardPost");
  // A board task's state as the hub keeps it (`TaskState`: waiting, ready, claimed, blocked, completed, failed,
  // canceled), in the board's own words.
  const task = () => str(d()?.state);
  const taskLabel = () => (Object.hasOwn(BOARD_TASK, task()) ? t(BOARD_TASK[task() as keyof typeof BOARD_TASK]) : "");
  const taskTone = () => (task() === "blocked" || task() === "failed" ? "bad" : task() === "completed" || task() === "canceled" ? "done" : task() === "claimed" ? "active" : "muted");
  return (
    <>
      <Head kind={t("threadBoot.entity.kind.board")} project={project.name()} projectRow={project.row()} state={taskLabel() ? { label: taskLabel(), tone: taskTone() } : null} />
      <Show when={d()?.channel}>
        <p class="ehm num">
          <span>{d()!.channel}</span>
          <Show when={d()?.seq}>
            <span>#{d()!.seq}</span>
          </Show>
        </p>
      </Show>
      <p class="eht ehl2">{title()}</p>
      <dl class="ehd">
        <Show when={d()?.author || d()?.created_at}>
          <Fact label={t("thread.entity.card.posted")}>
            <span class="ehw">
              <Show when={d()?.author}>
                <span>{d()!.author}</span>
              </Show>
              <Show when={d()?.created_at}>
                <span class="ehq">
                  <When at={n(d()!.created_at)} />
                </span>
              </Show>
            </span>
          </Fact>
        </Show>
      </dl>
      <Show when={words(d()?.summary)}>
        <p class="ehx ehl2">{words(d()?.summary)}</p>
      </Show>
    </>
  );
}

/** A View: its own icon and name, where it sits and stands, its live version and when that last changed. */
function ViewCard(props: Known): JSX.Element {
  const row = useRow(rowKindOf("view"), () => props.id);
  // The device's row says it live (renamed, pinned, hidden, a new version); else what the hub said.
  const said = createMemo((): Entity | null => (row() ? entityOfRow("view", row()!) : (props.detail ?? props.known)));
  const project = useProject(
    () => said()?.project,
    () => props.detail?.project_name ?? props.known?.project_name,
  );
  const state = () => viewStateLabel(str(said()?.state));
  // A pin keeps no versions of its own: its Deliverable or its Wiki doc does.
  const pin = () => !!said()?.deliverable || !!said()?.wiki_page;
  const version = () => (pin() ? 0 : n(row()?.version) || n(props.detail?.version));
  const updated = () => n(row()?.updated_at) || n(props.detail?.updated_at);
  return (
    <>
      {/* On no project's sidebar, once its row or the hub's answer says so: Home's. */}
      <Head kind={t("threadBoot.entity.kind.view")} project={project.name() ?? (said() && !said()!.project ? t("threadBoot.attach.home") : null)} projectRow={project.row()} home={!!said() && !said()!.project} state={state() ? { label: state(), tone: str(said()?.state) === "pinned" ? "muted" : "chip" } : null} />
      <p class="eht ehl2 ehpt">
        <RefIcon symbol={viewSymbol(said()?.icon)} own={ownIconOf(said()?.icon_custom)} class="ic" />
        <span>{str(said()?.title) || titleNow(props.id) || t("threadBoot.entity.kind.view")}</span>
      </p>
      <dl class="ehd">
        <Show when={version()}>
          <Fact label={t("thread.entity.card.version")}>
            <span class="num">v{version()}</span>
          </Fact>
        </Show>
        <Show when={updated()}>
          <Fact label={t("thread.entity.card.updated")}>
            <When at={updated()} />
          </Fact>
        </Show>
      </dl>
    </>
  );
}

/** A page, or anything else a chip names: its kind, project and title, and when it was last written. */
function Plain(props: { kind: string; id: string; detail: Entity | null; known: Entity | null }): JSX.Element {
  const d = () => props.detail ?? props.known;
  const project = useProject(() => d()?.project, () => d()?.project_name);
  const version = () => n(props.detail?.version);
  const updated = () => n(props.detail?.updated_at);
  return (
    <>
      <Head kind={KIND_LABEL[props.kind] ?? t("threadBoot.entity.reference")} project={project.name()} projectRow={project.row()} state={version() ? { label: `v${version()}`, tone: "muted" } : null} />
      <p class="eht ehl2">{str(d()?.title) || titleNow(props.id) || KIND_LABEL[props.kind] || t("threadBoot.entity.reference")}</p>
      <Show when={updated()}>
        <dl class="ehd">
          <Fact label={t("thread.entity.card.updated")}>
            <When at={updated()} />
          </Fact>
        </dl>
      </Show>
    </>
  );
}

// For the tests only: the card's controller state.
if ((globalThis as { __PILL_TEST__?: boolean }).__PILL_TEST__) {
  (globalThis as { __pillHover?: unknown }).__pillHover = { OPEN_MS, SWITCH_MS, CLOSE_MS, FOCUS_MS, PREFETCH_MS };
}
