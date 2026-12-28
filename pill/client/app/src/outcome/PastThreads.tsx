// A task's past threads (UNIFIED_SPEC 7.10, Task 3): under "Working on it", newest first, one row for each thread
// that had the task and let it go (the hub's `past_claims`, gap G20): its role, "Round 3, 3 h ago", how it ended and,
// under a pointer, a chevron. Five rows, then "Show N more", which shows the rest at once (ruling 15). No section at
// all for a task no thread has let go of. The thread that has it now joins the list once its claim ends; a turn that
// was interrupted keeps the claim, so it stays under "Working on it" until then (U6-T2 R2).

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row as Rec } from "@pill/sync";
import { Btn, Row } from "../kit";
import { ago, folded, showMore } from "../kit/say";
import { type PastClaim, pastClaimsOf } from "../model";
import { openThread, phone } from "../route";
import { cap, str } from "../ui";
import { ENDED, PAST_SHOWN, pastLabel, pastRole, pastSecond } from "./past";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/outcomes";

function PastRow(props: { c: PastClaim; project: string | null }): JSX.Element {
  const when = () => ago(props.c.ended_at);
  return (
    <Row
      icon={phone() ? undefined : "i-bubble"}
      name={pastRole(props.c, cap)}
      second={pastSecond(props.c, when())}
      trail={<span class="tkw">{ENDED[props.c.ended_how]}</span>}
      chevron={!phone()}
      label={pastLabel(props.c, when(), cap)}
      onClick={() => openThread(props.c.thread, props.project)}
    />
  );
}

export function PastThreads(props: { item: Rec }): JSX.Element {
  const claims = createMemo(() => pastClaimsOf(props.item));
  const [open, setOpen] = createSignal(false);
  const cut = () => folded(claims().length, open(), PAST_SHOWN);
  let list: HTMLUListElement | undefined;
  const more = () => {
    const at = cut().shown;
    setOpen(true);
    // The first row it adds takes the focus, so a keyboard carries on where the button was.
    requestAnimationFrame(() => list?.children[at]?.querySelector<HTMLElement>("button, a[href]")?.focus());
  };
  return (
    <Show when={claims().length > 0}>
      <section class="u-sec tkp" aria-labelledby="tkp-h">
        <h3 id="tkp-h">{t("outcomes.past.title")}</h3>
        <ul class="u-list" ref={(el) => (list = el)}>
          <For each={claims().slice(0, cut().shown)} keyed={(c) => `${c.thread}:${c.ended_at}`}>
            {(c) => (
              <li>
                <PastRow c={c()} project={str(props.item.project) || null} />
              </li>
            )}
          </For>
        </ul>
        <Show when={cut().hidden > 0}>
          <Btn kind={phone() ? "" : "quiet"} wide={phone()} class="u-more tkm" aria-label={t("outcomes.past.showMore", { more: showMore(cut().hidden) })} onClick={more}>
            {showMore(cut().hidden)}
          </Btn>
        </Show>
      </section>
    </Show>
  );
}
