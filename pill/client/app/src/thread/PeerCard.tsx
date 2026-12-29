// A question between sessions, in each of its states (board peer/v7, note 55): the asker's card (waiting, answered, no
// answer in time, not waiting, the asked session ended, the asked session woken to answer), the answer that came later,
// and the question as the asked session sees it. The other session is named by its live title, never its id, and opens.
// Its question and answer are drawn as the thread's own words are (`renderQuestion`, `renderAnswer`: code as code, ids
// as live chips), six lines of each until opened.

import { Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { openThread, place } from "../route";
import { useRow } from "../sync";
import { Ic, cap, str } from "../ui";
import { formatClock, formatElapsed, formatWait, isRawId } from "./peerConsultBlocks";
import type { PeerAnswerBlock, PeerAskBlock } from "./peerConsultBlocks";
import { useClamp } from "./useClamp";
import { useParked, whileShown } from "./parked";
import { t as say } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import { spaced } from "../i18n/spacing";
import type { Key } from "../i18n/types";

/** Reads the other session's thread row: the record's, unless a caller (a test, a preview) stands one in. */
export type ResolvePeer = (thread: string) => Row | null | undefined;
/** Opens the other session's thread, in its own project. */
export type OpenPeer = (thread: string, project: string | null) => void;

interface PeerProps {
  resolvePeer?: ResolvePeer;
  onOpenPeer?: OpenPeer;
  /** What "now" is, for the time waited (a test holds it still); the clock otherwise. */
  now?: () => number;
  /** Draws the question (the thread's own reply renderer, as `ConsultCard`'s answer); its plain words otherwise. */
  renderQuestion?: (text: string) => JSX.Element;
  /** Draws the answer the same way; its plain words otherwise. */
  renderAnswer?: (text: string) => JSX.Element;
}

let made = 0;

/** Show full question, Show full answer, Show less: only for words cut at six lines, and once opened. */
function More(props: { clamp: { long: () => boolean }; open: () => boolean; toggle: () => void; controls: string; what: "question" | "answer" }): JSX.Element {
  return (
    <Show when={props.clamp.long() || props.open()}>
      <button type="button" class="lk peer-more" aria-expanded={props.open() ? "true" : "false"} aria-controls={props.controls} onClick={() => props.toggle()}>
        {props.open() ? say("thread.note.showLess") : props.what === "question" ? say("thread.consult.fullQuestion") : say("thread.consult.fullAnswer")}
      </button>
    </Show>
  );
}

/** What a session is called on a card: its live title, else the name the entry carries, never an id. */
export function peerTitle(row: Row | null | undefined, label: string, fallback = say("thread.note.anotherSession")): string {
  const t = str(row?.title).trim();
  if (t && !isRawId(t)) return t;
  const l = label.trim();
  return l && !isRawId(l) ? l : fallback;
}

/** The other session: its row, its title and the project it lives in. */
function usePeer(thread: () => string, label: () => string, resolve: ResolvePeer | undefined) {
  // Solid runs a component once: the record is watched only when nothing stands in for it.
  const row: () => Row | null | undefined = resolve ? () => (thread() ? resolve(thread()) : null) : useRow("thread", () => thread() || null);
  return {
    title: () => peerTitle(row(), label()),
    // A row read with no project is a Home thread: it opens at Home. Only a row not read yet borrows the current place.
    project: (): string | null => {
      const r = row();
      if (!r) return place().project ?? null;
      return str(r.project) || null;
    },
  };
}

/** The other session's name, as a link into its thread (as words when the entry names no thread). */
function PeerLink(props: { thread: string; title: string; project: string | null; onOpen?: OpenPeer }): JSX.Element {
  return (
    <Show when={props.thread} fallback={<span class="xl">{props.title}</span>}>
      <button type="button" class="ln" onClick={() => (props.onOpen ?? openThread)(props.thread, props.project)}>
        {props.title}
      </button>
    </Show>
  );
}

/** Where the other session's name goes in a sentence: a mark no words hold. */
const NAME = "\u0001";

/** A sentence with the other session's link in it (`words`, its name given as `NAME`), wherever the language puts it. */
function Around(props: { words: string; title: string; children: JSX.Element }): JSX.Element {
  const part = (i: number) => props.words.split(NAME)[i] ?? "";
  const before = () => `${part(0)}${spaced(part(0), props.title) ? " " : ""}`;
  const after = () => `${spaced(props.title, part(1)) ? " " : ""}${part(1)}`;
  return (
    <>
      {before()}
      {props.children}
      {after()}
    </>
  );
}

/** The time waited so far, moved on every second while it is drawn and never after. */
function Waited(props: { from: number; now?: () => number; class?: string }): JSX.Element {
  const [tick, setTick] = createSignal(Date.now(), { ownedWrite: true });
  // Not in a thread kept out of sight: said afresh as it comes back.
  whileShown(useParked(), () => {
    setTick(Date.now());
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const now = () => (props.now ? (tick(), props.now()) : tick());
  // A timer, not news: a screen reader is not told every second.
  return (
    <span class={props.class ?? "xn num"} role="timer" aria-live="off">
      {formatElapsed(now() - props.from)}
    </span>
  );
}

/** The spinner of a line that waits. */
const Run = () => (
  <span class="run mv" aria-hidden="true">
    <i />
  </span>
);

/** A question this thread asked another session, or one another session asked it. */
export function PeerAskCard(props: PeerProps & { block: PeerAskBlock }): JSX.Element {
  const id = `peer${(++made).toString(36)}`;
  const b = () => props.block;
  // The thread hands the card a new block on every piece it reads: the words are drawn again only when they change.
  const question = createMemo(() => b().question);
  const answer = createMemo(() => b().answer ?? "");
  const [qOpen, setQOpen] = createSignal(false, { ownedWrite: true });
  const [aOpen, setAOpen] = createSignal(false, { ownedWrite: true });
  const q = useClamp(qOpen, () => setQOpen(true));
  const a = useClamp(aOpen, () => setAOpen(true));
  // The question, six lines of it until opened: a block, so the reply renderer's paragraphs are whole in it.
  const asked = () => (
    <>
      <div class="xq" id={`${id}-q`} ref={q.ref} data-clamp={qOpen() ? undefined : ""} data-long={q.long() && !qOpen() ? "" : undefined}>
        {props.renderQuestion ? props.renderQuestion(question()) : question()}
      </div>
      <More clamp={q} open={qOpen} toggle={() => setQOpen((v) => !v)} controls={`${id}-q`} what="question" />
    </>
  );
  // The answer's words beside its mark, six lines of them until opened.
  const said = () => (
    <div class="xa-b" id={`${id}-a`} ref={a.ref} data-clamp={aOpen() ? undefined : ""} data-long={a.long() && !aOpen() ? "" : undefined}>
      {props.renderAnswer ? props.renderAnswer(answer()) : answer()}
    </div>
  );
  const more = () => <More clamp={a} open={aOpen} toggle={() => setAOpen((v) => !v)} controls={`${id}-a`} what="answer" />;
  const peer = usePeer(() => b().peerThread, () => b().peerLabel, props.resolvePeer);
  const link = () => <PeerLink thread={b().peerThread} title={peer.title()} project={peer.project()} onOpen={props.onOpenPeer} />;
  const clock = () => formatClock(b().at, props.now?.());
  const answered = () => b().state === "answered" && !!b().answer;
  const waits = () => b().state === "waiting" && b().blocking;
  const endedAt = () => (b().answeredAt ? formatClock(b().answeredAt, props.now?.()) : "");

  return (
    <Show
      when={b().direction === "incoming"}
      fallback={
        <div class="peer" role="group" aria-label={say("thread.peer.toAnother")} data-state={b().state}>
          <p class="xh">
            <Ic i="i-bubble" class="ic s" />
            <span class="pw">
              <Show when={b().woke} fallback={<Around words={say("thread.peer.asked", { name: NAME })} title={peer.title()}>{link()}</Around>}>
                <Around words={say("thread.peer.woke", { name: NAME })} title={peer.title()}>{link()}</Around>
              </Show>
            </span>
            <span class="q num">{clock()}</span>
          </p>
          <Show when={!b().blocking && b().state !== "ended"}>
            <p class="xt">{say("thread.peer.notWaiting")}</p>
          </Show>
          {asked()}
          <Show when={waits()}>
            <p class="xa q xw" role="status">
              <Run />
              <span>{say("thread.peer.waitingFor", { name: peer.title() })}</span>
              <Waited from={b().at} now={props.now} />
            </p>
          </Show>
          <Show when={answered()}>
            <div class="xa">
              <Ic i="i-go" class="ic s" />
              {said()}
              <Show when={b().answeredAt && b().answeredAt! >= b().at}>
                <span class="xn q num">{say("thread.peer.after", { time: formatElapsed(b().answeredAt! - b().at) })}</span>
              </Show>
            </div>
            {more()}
          </Show>
          <Show when={b().state === "timed_out"}>
            <p class="xa q">
              <Ic i="i-go" class="ic s" />
              <span>{b().waitMs ? say("thread.consult.noAnswerInWentOn", { time: formatWait(b().waitMs) }) : say("thread.consult.noAnswerInTimeWentOn")}</span>
            </p>
          </Show>
          <Show when={b().state === "ended"}>
            <p class="xa q xe">
              <Ic i="i-help" class="ic s" />
              <span>{endedAt() ? say("thread.peer.cameBackAt", { name: peer.title(), time: endedAt() }) : say("thread.peer.cameBack", { name: peer.title() })}</span>
            </p>
          </Show>
        </div>
      }
    >
      <div class="peer in" role="group" aria-label={say("thread.peer.fromAnother")} data-state={b().state}>
        <p class="xh">
          <Ic i="i-bubble" class="ic s" />
          <span class="pw">
            <Show when={b().peerRole}>
              <b class="xr">{cap(b().peerRole!)}</b>
              <span class="sr">, </span>
            </Show>
            <Around words={say("thread.peer.theyAsked", { name: NAME })} title={peer.title()}>{link()}</Around>
          </span>
          <span class="q num">{clock()}</span>
        </p>
        {asked()}
        <Show when={answered()}>
          <div class="xa">
            <Ic i="i-go" class="ic s" />
            {said()}
            <Show when={b().answeredAt}>
              <span class="xn q num">{formatClock(b().answeredAt, props.now?.())}</span>
            </Show>
          </div>
          {more()}
        </Show>
        <Show when={b().state === "waiting" || b().state === "sent"}>
          <p class="xa q xw" role="status">
            <Run />
            <span>{say("thread.peer.afterStep")}</span>
          </p>
        </Show>
        <Show when={b().state === "timed_out"}>
          <p class="xa q">
            <Ic i="i-go" class="ic s" />
            <span>{b().waitMs ? say("thread.peer.noAnswerInTheyWentOn", { time: formatWait(b().waitMs), name: peer.title() }) : say("thread.peer.noAnswerInTimeTheyWentOn", { name: peer.title() })}</span>
          </p>
        </Show>
        <Show when={b().state === "ended"}>
          <p class="xa q xe">
            <Ic i="i-help" class="ic s" />
            {/* The asked side's own session ended: never said as the asker's ending. */}
            <span>{endedAt() ? say("thread.peer.endedAt", { time: endedAt() }) : say("thread.peer.ended")}</span>
          </p>
        </Show>
      </div>
    </Show>
  );
}

/** How an answer reached its asker after the question's card: later in the turn, at its next step, or by waking it. */
const ARRIVED = {
  late: "thread.peer.late",
  async: "thread.peer.lateAtStep",
  woke: "thread.peer.lateWoke",
} as const satisfies Record<PeerAnswerBlock["arrival"], Key>;

/** An answer from another session that came after its question's card was drawn. */
export function PeerAnswerCard(props: PeerProps & { block: PeerAnswerBlock }): JSX.Element {
  const id = `peer${(++made).toString(36)}`;
  const b = () => props.block;
  const answer = createMemo(() => b().answer);
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const a = useClamp(open, () => setOpen(true));
  const peer = usePeer(() => b().peerThread, () => b().peerLabel, props.resolvePeer);
  return (
    <div class="peer lt" role="group" aria-label={say("thread.peer.lateAnswer")} data-arrival={b().arrival}>
      <p class="xh">
        <Ic i="i-bubble" class="ic s" />
        <span class="pw">
          <Around words={say("thread.peer.answerFrom", { name: NAME })} title={peer.title()}>
            <PeerLink thread={b().peerThread} title={peer.title()} project={peer.project()} onOpen={props.onOpenPeer} />
          </Around>
        </span>
        <span class="q num">{formatClock(b().at, props.now?.())}</span>
      </p>
      <p class="xt">{say(ARRIVED[b().arrival])}</p>
      <div class="xa">
        <Ic i="i-go" class="ic s" />
        <div class="xa-b" id={`${id}-a`} ref={a.ref} data-clamp={open() ? undefined : ""} data-long={a.long() && !open() ? "" : undefined}>
          {props.renderAnswer ? props.renderAnswer(answer()) : answer()}
        </div>
      </div>
      <More clamp={a} open={open} toggle={() => setOpen((v) => !v)} controls={`${id}-a`} what="answer" />
    </div>
  );
}
