// Quiet lines of the flow's activity family (UNIFIED_SPEC 7.2, the foot and the flow, rule 3): one row each, the icon
// first and the chevron last, 32px on the desktop and 44px on the phone, no gap between lines that follow one another.
//
// - A tool call in the background (T4): "Started in the background: Build the client" where it started, and
//   "Finished in the background: Build the client, 4 min" where it ended ("Failed", "Stopped" and "Timed out" too, a
//   failed one with the fault icon). A press opens its output, the job sheet.
// - A discussion this thread opened with Hive (S6): "Opened a discussion with Hive: {title}", which opens the discussion.
//   Never in the background group, and never counted by the live end.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { openThread } from "../route";
import { Ic, Stamp } from "../ui";
import { backgroundLine, discussionLine } from "./blocks";
import type { Block } from "./blocks";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";

export function BackgroundLine(props: { block: Extract<Block, { kind: "background" }>; onOpen: (job: string, from: HTMLElement) => void }): JSX.Element {
  const bad = () => props.block.edge === "end" && props.block.state === "failed";
  const words = () => backgroundLine(props.block);
  return (
    <div class="act bgl" data-k={props.block.key} data-edge={props.block.edge} data-state={props.block.state}>
      <button type="button" class="act-b" aria-haspopup="dialog" aria-label={t("thread.job.openOutput", { line: words() })} onClick={(e) => props.onOpen(props.block.job, e.currentTarget)}>
        <Ic i={bad() ? "i-fault" : "i-term"} class={bad() ? "ic s act-i bad" : "ic s act-i"} />
        <span class="act-t one">{words()}</span>
        <Stamp at={props.block.at} class="act-ts" />
        <Ic i="i-chev" class="ic s act-c" />
      </button>
    </div>
  );
}

export function DiscussionLine(props: { block: Extract<Block, { kind: "discussion" }> }): JSX.Element {
  const words = () => discussionLine(props.block.title);
  return (
    <div class="act dsl" data-k={props.block.key}>
      <button type="button" class="act-b" aria-label={t("thread.note.discussionOpen", { line: words() })} onClick={() => openThread(props.block.thread, props.block.project)}>
        <Ic i="i-bubble" class="ic s act-i" />
        <span class="act-t one">{words()}</span>
        <Show when={props.block.at}>
          <Stamp at={props.block.at} class="act-ts" />
        </Show>
        <Ic i="i-chev" class="ic s act-c" />
      </button>
    </div>
  );
}
