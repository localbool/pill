// Step 2's how-to (7.7): "Before you connect", the catalog's setup steps numbered, each with its own button (a command
// to copy in a box of its own, a page to open), and "Good to know", the catalog's tips. On the phone the provider's
// summary leads in full (its row had to cut it short) and the tips fold under the fields. A copy answers in place
// (ruling 31): the kit's Copy button, with no toast on success.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { CopyButton } from "../../kit/Code";
import { Fold } from "../../kit/Fold";
import { Facts } from "../../kit/Row";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { WORDS, who } from "./setupWords";
import type { Entry } from "./setupWords";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";

/** Where a link out goes, by its site: "Open dashboard.linqapp.com". Only an https address is ever linked. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** A value the owner copies (a command, the number, the phrase): in mono, in a box of its own, with Copy at its end. */
export function CopyBox(props: { value: string; shown?: string; label: string }): JSX.Element {
  return (
    <span class="uw-box">
      <code class="uw-mono">{props.shown ?? props.value}</code>
      <CopyButton text={() => props.value} label={props.label} />
    </span>
  );
}

export function HowTo(props: { entry: Entry }): JSX.Element {
  const e = () => props.entry;
  return (
    <section class="uw-how" aria-label={`${WORDS.beforeYouConnect} ${who(e())}`}>
      <Show when={phone() && e().summary}>
        <p class="uw-lead">{e().summary}</p>
      </Show>
      <Show when={e().setup_steps.length}>
        <h3 class="uw-h3">{WORDS.beforeYouConnect}</h3>
        <ol class="uw-how-steps">
          <For each={e().setup_steps}>
            {(s) => (
              <li>
                <p class="uw-how-t">{s.text}</p>
                <Show when={s.copy}>{(c) => <CopyBox value={c()} label={t("assistant.set.copyWhat", { what: c() })} />}</Show>
                <Show when={s.url && hostOf(s.url) ? s.url : null}>
                  {(url) => (
                    <a class="u-btn uw-out" href={url()} target="_blank" rel="noreferrer noopener">
                      <Ic i="i-open" class="u-ic" />
                      <span>{t("assistant.openWho", { name: hostOf(url()) })}</span>
                    </a>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </section>
  );
}

/** The catalog's tips as facts: a name and what it means, with the words to copy in a box where one is given. */
export function Tips(props: { tips: Entry["tips"] }): JSX.Element {
  return <Facts facts={props.tips.map((x) => ({ k: x.title, v: x.copy ? <><span>{x.text}</span> <CopyBox value={x.copy} label={t("assistant.set.copyWhat", { what: x.copy })} /></> : x.text, long: true }))} />;
}

/** "Good to know": open under the step's action on the desktop, folded before the foot on the phone. */
export function GoodToKnow(props: { entry: Entry }): JSX.Element {
  return (
    <Show when={props.entry.tips.length}>
      <Show
        when={phone()}
        fallback={
          <section class="uw-good">
            <h3 class="uw-h3">{WORDS.goodToKnow}</h3>
            <Tips tips={props.entry.tips} />
          </section>
        }
      >
        <Fold summary={WORDS.goodToKnow} class="uw-good">
          <Tips tips={props.entry.tips} />
        </Fold>
      </Show>
    </Show>
  );
}
