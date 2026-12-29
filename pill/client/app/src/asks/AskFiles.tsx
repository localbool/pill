// The files an ask pins, named on its card in a thread: a card that asks about a file says so, and one press opens the ask
// expanded with the file beside its questions. Names alone, read once the card is drawn; nothing for an ask with none.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { link } from "../sync";
import { Ic } from "../ui";
import type { DeliverablePinRecord } from "../deliverables/types";
import { pinsOfAsk } from "./askPins";
import { fileIcon } from "./FileTabs";
import { openAskExpanded } from "./openAsk";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export function AskFiles(props: { ask: string; count: number | undefined; rev: unknown }): JSX.Element {
  const [pins, setPins] = createSignal<readonly DeliverablePinRecord[]>([], { ownedWrite: true });
  const key = createMemo(() => (props.count ? `${props.ask}|${props.count}|${String(props.rev ?? "")}|${link()}` : ""));
  createEffect(key, (k) => {
    if (!k) return void setPins([]);
    let gone = false;
    const ask = props.ask;
    void pinsOfAsk(ask).then(
      (p) => {
        if (!gone) setPins(p);
      },
      () => {},
    );
    return () => void (gone = true);
  });
  return (
    <Show when={pins().length > 0}>
      <div class="afl" role="group" aria-label={t("asks.files")}>
        <For each={pins()}>
          {(p) => (
            <button type="button" class="afl-f" title={p.name} onClick={() => openAskExpanded(props.ask, p.deliverable)}>
              <Ic i={fileIcon(p.media_type)} class="ic s" />
              <span class="afl-n">{p.name}</span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}
