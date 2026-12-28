// A template thread's brief, at the head of the composer: what it is (its kind and subject) on one line, folded,
// so the field below stays the member's own for anything to add. Opened, it shows what goes with Start: the facts,
// the instruction as it will be sent (read only: anything to change or add goes in the composer before Start), and
// whether a longer spec travels with it. The instruction is as tall as its text; what the thread has no room for
// scrolls as one, under that line, so the composer and Start stay on the screen. Used by every prefilled template
// (Add a custom plugin with agent, a role's refinement, a status fix).

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import type { Brief } from "../route";
import { setBrief } from "../route";
import { briefContextLine } from "./brief";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";

export function BriefHeader(props: { brief: Brief; fallbackTitle: string; forHive: boolean }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const facts = () => props.brief.facts.filter(([, v]) => v.trim());
  return (
    <section class="brc" aria-label={t("threadBoot.note.brief.title")}>
      <Collapsible class="brcc" open={open()} onOpenChange={(o: boolean) => setOpen(o)}>
        <header class="brh">
          <span class="brk">{props.brief.chip?.kind ?? props.brief.kind}</span>
          {/* No overflow clip here: the trigger's box starts on the heading's start edge (no negative pull), so its hover fill shows whole and never reaches into the kind pill's gap. */}
          <h2>
            <CollapsibleTrigger class="brt">
              <span class="one">{props.brief.chip?.subject ?? props.brief.subject ?? props.fallbackTitle}</span>
              <Ic i="i-chev" class="ic s brv" />
            </CollapsibleTrigger>
          </h2>
          <span class="brn">{t("threadBoot.note.brief.notSent")}</span>
          <button type="button" class="ib" aria-label={t("threadBoot.note.brief.remove")} onClick={() => setBrief(null)}>
            <Ic i="i-x" />
          </button>
        </header>
        <CollapsiblePanel class="brp" keepMounted>
          <Show when={facts().length}>
            <dl class="brf">
              <For each={facts()}>
                {([k, v]) => (
                  <div>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                )}
              </For>
            </dl>
          </Show>
          <span class="brl" id="brc-l">
            {props.forHive ? t("threadBoot.note.brief.forHive") : t("threadBoot.note.brief.forAgent")}
          </span>
          <div id="brc-e" class="bre" role="region" aria-labelledby="brc-l" tabindex="0">
            {props.brief.instruction}
          </div>
          <Show when={briefContextLine(props.brief)}>{(line) => <p class="brx">{line()}</p>}</Show>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
