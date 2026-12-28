// The first screen: what Pill is, done rather than told. What is typed is printed on one capsule; sent, every one of
// them turns and has it. Nothing here reaches the hub.

import { Show, createSignal, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { announce } from "../../shell/Announcer";
import { hapticTick } from "../../platform/haptics";
import { after, less } from "../../craft/clock";
import { progress, setProgress } from "../live";
import { Go, I } from "../parts";
import { Pane } from "./parts";
import type { Take } from "./take";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/onboarding";

/** As long as is still read on a capsule. */
const MOST = 22;
/** What is told by itself, in the language the guide speaks then. */
const first = (): string => t("onboarding.meet.first");

/** `join`: connecting to another device's Pill is offered, in one quiet line. `again`: choosing which Pill, once more: its
 *  two ways are what there is to do, in place of the setup's. */
export function Meet(props: { take: Take; first: boolean; join?: boolean; again?: JSX.Element }): JSX.Element {
  const [text, setText] = createSignal("", { ownedWrite: true });
  /** What it shows by itself, the first time: over as soon as the member types or sends something of their own. */
  let shown: (() => void)[] = [];
  const mine = () => {
    for (const f of shown.splice(0)) f();
  };
  onSettled(() => {
    if (props.take.told) return;
    const FIRST = untrack(first);
    // The first time it is shown once: they come in, one is told, and all of them know.
    if (!props.first || less()) return void props.take.knew(FIRST);
    shown = [after(900, () => props.take.type(FIRST)), after(1650, () => props.take.tell(FIRST))];
    return () => {
      mine();
      if (!props.take.told) props.take.told = FIRST;
    };
  });
  const tell = () => {
    const words = text().trim();
    if (!words) return;
    mine();
    props.take.tell(words);
    hapticTick();
    announce(t("onboarding.meet.heard", { words }));
    setText("");
  };
  const met = () => !progress().tourDone && setProgress((p) => ({ ...p, tourDone: true }));
  return (
    <Pane
      big
      h={
        <>
          {t("onboarding.meet.tellOne")}
          <span>{t("onboarding.meet.allKnow")}</span>
        </>
      }
      lede={t("onboarding.meet.lede")}
      acts={
        <Show when={!props.again} fallback={props.again}>
          <span class="ofl-act" onClick={met}>
            <Go step="assistant" class="onb-btn pri">
              {t("onboarding.setUp")}
            </Go>
          </span>
          <span class="ofl-act" onClick={met}>
            <Go step="agent" class="onb-btn q">
              {t("onboarding.meet.byAgent")}
            </Go>
          </span>
          <Show when={props.join}>
            <Go step="join" class="ofl-have" label={t("onboarding.meet.haveLabel")}>
              {t("onboarding.meet.have")}
              <b>{t("onboarding.join.connect")}</b>
            </Go>
          </Show>
        </Show>
      }
    >
      <form
        class="ofl-cp"
        onSubmit={(e) => {
          e.preventDefault();
          tell();
        }}
      >
        <input
          type="text"
          value={text()}
          maxlength={MOST}
          placeholder={t("onboarding.meet.placeholder")}
          aria-label={t("onboarding.meet.field")}
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="send"
          onInput={(e) => {
            mine();
            setText(e.currentTarget.value);
            const words = e.currentTarget.value.trim();
            // typed and taken out again before anything was told: the first line after all, never blank ones
            if (words || props.take.told) props.take.type(words);
            else props.take.tell(first());
          }}
        />
        <button type="submit" class="ofl-snd" aria-label={t("onboarding.meet.send")} aria-disabled={text().trim() ? undefined : "true"}>
          <I i="i-up" />
        </button>
      </form>
    </Pane>
  );
}
