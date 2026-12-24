// A web address drawn as a card: its title (else its host, else the address), its note, its host, and the way out. One
// card for every link a person reads in the Inbox: an ask's link block (`ReviewBlocks`), and a notice's links on Notice
// Focus (`NoticeView`) and in its sheet (`NoticeDetailSheet`). Only `https://` and `http://` are drawn (`safeWeb`); any
// other address (`javascript:`, `data:`) draws nothing.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic } from "../ui";
import { hostOf, linkCardLines, safeWeb } from "./noticeAttachments";

export { hostOf, linkCardLines, safeWeb };

export function LinkCard(props: { block: Row }): JSX.Element {
  const url = () => safeWeb(props.block.url);
  const lines = () => linkCardLines(props.block);
  return (
    <Show when={url()}>
      {(u) => (
        <a class="rbk rbk-link" href={u()} target="_blank" rel="noreferrer">
          <Ic i="i-link" class="ic s" />
          <span class="rbk-lt">
            <b class="one">{lines()?.head ?? u()}</b>
            <Show when={lines()?.note}>
              <span class="q">{lines()!.note}</span>
            </Show>
            <Show when={lines()?.host}>
              <span class="q one num">{lines()!.host}</span>
            </Show>
          </span>
          <Ic i="i-out" class="ic s" />
        </a>
      )}
    </Show>
  );
}
