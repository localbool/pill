// The Inbox's way to its History (`InboxHistory.tsx`): a quiet press in the Inbox's head on every frame (the desktop's
// and the tablet's `NeedsYou`, the phone's `MobileInbox`), there even with nothing in the Inbox, on a hub that offers it
// (`inbox_history`).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { hasFeature } from "../features";
import { go } from "../route";
import { Btn, IconBtn } from "../kit/Button";
import { inboxPlace, type InboxScopeId } from "./inboxScope";
import "./inbox-history.css";

/**
 * The History link the Inbox's head carries, on every frame: there even with nothing in the Inbox, and nothing at all
 * on a hub that does not offer it. The kit's own controls, so the clock sits centred beside its word (`Btn`'s `icon`)
 * or alone in a round press (`IconBtn`).
 */
export function HistoryLink(props: { where: InboxScopeId; class?: string; iconOnly?: boolean }): JSX.Element {
  const to = () => go(inboxPlace(props.where, { history: true }));
  const cls = () => (props.class ? `ih-link ${props.class}` : "ih-link");
  return (
    <Show when={hasFeature("inbox_history")}>
      <Show
        when={!props.iconOnly}
        fallback={<IconBtn icon="i-clock" label="Inbox history" class={cls()} onClick={to} />}
      >
        <Btn kind="quiet" icon="i-clock" class={cls()} title="Inbox history" aria-label="Inbox history" onClick={to}>
          History
        </Btn>
      </Show>
    </Show>
  );
}
