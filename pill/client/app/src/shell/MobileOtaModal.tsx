// "Update available" in the iOS / Android app: a signed UI update already on the device, offered each time the app is
// opened (or once the member is idle, when it lands meanwhile). A sheet from the foot on the phone, a centred window on a
// tablet. It says that and nothing more: versions and what changed come with the hub's own update. Its two ways out are
// Update now, which swaps it in and loads it at once, and Later, which puts it away until the app is opened again
// (`mobileOtaLogic.ts`). Nothing of it is drawn while an update is looked for or downloaded.

import { Show, createEffect, createMemo, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import "../i18n/catalogs/en/panels";
import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { Btn, Sheet } from "../kit";
import { Ic } from "../ui";
import { dismissMobileOta, followMobileOta, otaPrompt, otaWaiting, updateMobileOta } from "./mobileOta";
import { OTA_WAIT_WORDS } from "./mobileOtaLogic";
import "./MobileOtaModal.css";

/** An address that changes this soon after the window came up is the app finding its first screen, not the member leaving. */
const SETTLING_MS = 3_000;

/** Mounted once, in the app's frame. `paused`: the frame is out of reach (the first sync's screen, the App lock). */
export function MobileOtaHost(props: { paused: () => boolean }): JSX.Element {
  onSettled(() => followMobileOta(() => props.paused()));
  const open = createMemo(() => otaPrompt().staged !== null);
  const applying = () => otaPrompt().phase === "applying";
  const failed = () => otaPrompt().phase === "failed" && !otaWaiting();
  /** Why Update did not take, or waits: a word, its mark, and whether it reads as a fault. */
  const said = createMemo((): { words: string; mark: string; fault: boolean } | null => {
    const why = otaWaiting();
    if (why) return { words: OTA_WAIT_WORDS[why], mark: why === "sending" ? "i-upl" : why === "unsent" ? "i-fault" : "i-edit", fault: why === "unsent" };
    return failed() ? { words: t("panels.ota.failed"), mark: "i-fault", fault: true } : null;
  });
  let openedAt = 0;
  createEffect(open, (up) => void (up && (openedAt = Date.now())));
  return (
    <Sheet
      open={open()}
      title={t("panels.ota.available")}
      class="mota"
      // Update now and Later are the only two: no third way out in the corner. An Enter meant for something else, as this
      // comes up by itself, lands on the safe one.
      canClose={() => false}
      initialFocus=".mota-no"
      canDrag={() => !applying()}
      onClose={dismissMobileOta}
      onAway={() => Date.now() - openedAt > SETTLING_MS && dismissMobileOta()}
      foot={
        <>
          <Btn class="mota-no" aria-disabled={applying() ? "true" : undefined} onClick={dismissMobileOta}>
            {t("common.later")}
          </Btn>
          <Btn kind="pri" class="mota-go" aria-disabled={applying() || otaWaiting() ? "true" : undefined} aria-busy={applying() ? "true" : undefined} onClick={() => void updateMobileOta()}>
            {t(applying() ? "shell.health.updating" : failed() ? "common.tryAgain" : "panels.ota.updateNow")}
          </Btn>
        </>
      }
    >
      <Show when={said()}>
        {(s) => (
          <p class={["u-note mota-said", { fault: s().fault }]} role="alert">
            <Ic i={s().mark} class="u-ic" />
            <span>{s().words}</span>
          </p>
        )}
      </Show>
    </Sheet>
  );
}
