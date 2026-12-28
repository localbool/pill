// Naming the assistant: the workspace's real name for it (`workspace.name_assistant`), printed on Pill's own capsule as
// it is typed, and its picture where the hub keeps one. Continue keeps the name on show; there is nothing to skip.

import { For, Show, createEffect, flush } from "solid-js";
import type { JSX } from "@solidjs/web";
import { ASSISTANT_NAME } from "../../ui";
import { AssistantAvatar } from "../../assistant/AssistantAvatar";
import { useAssistantPictureEdit } from "../../assistant/AssistantAvatar";
import { useSettings } from "../../settings/state";
import { generalDrawn } from "../../settings/find";
import { hapticTick } from "../../platform/haptics";
import { setProgress } from "../live";
import type { Setup } from "../live";
import { draft, nameState, nameWhy, saveName, setDraft, setNameState } from "../name";
import { I, openOnboarding } from "../parts";
import { Pane } from "./parts";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/onboarding";

const IDEAS = [ASSISTANT_NAME, "Ada", "Otto", "Scout"];

export function Name(props: { s: Setup; onTurn: () => void }): JSX.Element {
  const settings = useSettings();
  const pic = useAssistantPictureEdit();
  const current = () => props.s.name();
  const value = () => draft() ?? current();
  let add: HTMLButtonElement | undefined;
  createEffect(
    () => nameState() === "saved" && draft() !== null && draft()!.trim() === current(),
    (synced) => void (synced && setDraft(null)),
  );
  const edit = (v: string) => {
    setDraft(v);
    if (nameState() !== "saving") setNameState("idle");
  };
  const next = async () => {
    if (!(await saveName())) return;
    setProgress((p) => ({ ...p, nameDone: true }));
    openOnboarding("harnesses");
  };
  const failed = () => nameState() === "failed";
  return (
    <Pane
      h={t("onboarding.name.title")}
      lede={t("onboarding.name.lede")}
      acts={
        <button type="button" class="onb-btn pri" onClick={() => void next()}>
          {t("common.continue")}
        </button>
      }
    >
      <form
        class="ofl-name"
        onSubmit={(e) => {
          e.preventDefault();
          void next();
        }}
      >
        {/* Only for a hub that keeps an assistant's picture (its record names the setting): an older one never offers it. */}
        <Show when={generalDrawn(settings() ?? []).assistantPicture}>
          <button type="button" class="ofl-pic" ref={(el) => (add = el)} aria-label={props.s.picture() ? t("onboarding.name.changePictureLabel") : t("onboarding.name.addPictureLabel")} aria-disabled={pic.busy() ? "true" : undefined} onClick={() => !pic.busy() && pic.choose()}>
            <AssistantAvatar size={40} at={props.s.picture()} fallback={<I i="i-img" />} />
          </button>
          {pic.input()}
        </Show>
        <input
          class="ofl-in"
          id="onb-name"
          type="text"
          value={value()}
          maxlength={40}
          aria-label={t("onboarding.name.label")}
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          autocapitalize="words"
          enterkeyhint="next"
          aria-describedby="onb-name-s"
          aria-invalid={failed() ? "true" : undefined}
          onInput={(e) => edit(e.currentTarget.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => void saveName()}
        />
        <Show when={props.s.picture()}>
          <button type="button" class="ofl-quiet" aria-label={t("onboarding.name.removePictureLabel")} onClick={() => void pic.remove().then((ok) => ok && add?.focus({ preventScroll: true }))}>
            {t("common.remove")}
          </button>
        </Show>
      </form>
      <p class={{ "ofl-say": true, "onb-fault": failed() || !!pic.why() }} id="onb-name-s" role="status">
        {failed() ? nameWhy() : pic.why()}
      </p>
      <div class="ofl-ideas" role="group" aria-label={t("onboarding.name.ideas")}>
        <For each={IDEAS}>
          {(n) => (
            <button
              type="button"
              class="onb-chip"
              aria-pressed={value().trim() === n ? "true" : "false"}
              onClick={() => {
                if (value().trim() === n) return;
                hapticTick();
                props.onTurn();
                edit(n);
                // the name is read back as it is saved: it has to be there by then
                flush();
                void saveName();
              }}
            >
              {n}
            </button>
          )}
        </For>
      </div>
    </Pane>
  );
}
