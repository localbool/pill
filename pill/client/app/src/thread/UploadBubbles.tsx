// A thread's messages waiting on their files, drawn as the bubbles they will be. Apart from the strip over the composer
// (`UploadSend.tsx`, whose chip, foot and words these are): a bubble draws a sent message's words, with all they may
// carry, and only a thread's pane needs that.

import { For, Show, createMemo, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { EntityChip } from "../attach/EntityChip";
import { SentText } from "../attach/Sent";
import { arriveSent, relaySent } from "../kit/motion";
import { Foot, UpChip, filesOf, wordsOf } from "./UploadSend";
import { outgoingBubbles, spokenValue } from "./uploadSend";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";

/** The thread's messages waiting on their files, as the bubbles they will be, after those drawn as sent. */
export function UploadBubbles(props: { thread: string; messageable: boolean }): JSX.Element {
  return (
    <For each={outgoingBubbles(props.thread)} keyed={(i) => i.id}>
      {(item) => {
        const words = createMemo(() => wordsOf(spokenValue(item())));
        const files = createMemo(() => filesOf(item()));
        // Only its words still to come (a message all spoken): the foot alone, its hairline and "Transcribing…".
        const bare = () => !words() && !files().length && !item().refs.length && !item().notes.length && !item().cites.length;
        let bubble: HTMLElement | undefined;
        onSettled(() => {
          if (bubble) arriveSent(bubble, item().id, item().at);
        });
        // Its files kept, the message takes its place: arrived already.
        onCleanup(() => relaySent());
        return (
          <article class={{ me: true, "me-snt": true, "me-up": true, "me-up-dic": !!item().dictation, "me-up-only": bare() }} data-up={item().id} data-phase={item().phase()} data-dictation={item().dictation?.handle.state()} ref={(el: HTMLElement) => (bubble = el)}>
            <h3 class="sr">{t("thread.upload.you")}</h3>
            <Show when={files().length > 0}>
              <ul class="acs sent me-up-files" aria-label={t("thread.upload.files")}>
                <For each={files()} keyed={(f) => f.key}>
                  {(f) => (
                    <li>
                      <UpChip f={f()} thread={props.thread} messageable={props.messageable} />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <Show when={item().refs.length > 0 || item().notes.length > 0}>
              <ul class="acs sent me-up-refs" aria-label={t("thread.upload.refs")}>
                <For each={item().refs}>
                  {(r) => (
                    <li>
                      <EntityChip kind={r.kind} id={r.id} label={r.title} sure />
                    </li>
                  )}
                </For>
                <Show when={item().notes.length > 0}>
                  <li class="chip me-up-notes">
                    <Ic i="i-note" class="ic s" />
                    <span class="num">{item().notes.length}</span>
                  </li>
                </Show>
              </ul>
            </Show>
            <For each={item().cites}>
              {(c) => (
                <figure class="cte">
                  <blockquote>
                    <p>{c.excerpt}</p>
                  </blockquote>
                  <Show when={c.comment}>
                    <figcaption>{c.comment}</figcaption>
                  </Show>
                </figure>
              )}
            </For>
            <Show when={words()}>
              <SentText text={words()} thread={props.thread} messageable={props.messageable} tag={() => null} />
            </Show>
            <Foot item={item()} into={props.thread} />
          </article>
        );
      }}
    </For>
  );
}
