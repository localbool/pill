// Settings → Updates, "Mobile app": the iOS / Android app's own screens, updated apart from the hub (the signed UI
// update, `shell/mobileOta.ts`). How it stands, the track where it is not Stable, and, while an update runs, the version
// built into the app with Reset at its end; under them Update now (once one is staged) and Check now. No version is ever
// named, as in the window: those are the hub's, in the section Version above. Reset is never refused, as it is the way out of an update that does not work: where it would
// lose something, its row says what and asks first. Drawn in an app that takes these updates alone: never in a browser, the desktop app or
// F-Droid's.

import { Show, createEffect, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { checkMobileOta, forgetMobileOtaWait, mobileOtaResetLoss, otaPrompt, otaState, otaWaiting, readMobileOta, resetMobileOta, updateMobileOta } from "../shell/mobileOta";
import { OTA_RETRY_MS, OTA_WAIT_WORDS, otaStatus } from "../shell/mobileOtaLogic";
import { LActs, LRow, LRows, LSection } from "./DetailParts";
import { Why } from "./Form";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { said } from "./findWords";

/** What Settings' search finds here: the section, and the row that ends in Reset while there is one. */
export const MOBILE_APP = "Mobile app";
export const BUILT_IN = "Built-in version";

/** `beside`: the hub's own Update is on the page, which has one main action at most: this one is then a plain pill. */
export function MobileOtaSection(props: { beside?: boolean }): JSX.Element {
  onSettled(() => void readMobileOta());
  return (
    <Show when={otaState().enabled}>
      <Rows beside={!!props.beside} />
    </Show>
  );
}

function Rows(props: { beside: boolean }): JSX.Element {
  const [checking, setChecking] = createSignal(false, { ownedWrite: true });
  const [resetting, setResetting] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const applying = () => otaPrompt().phase === "applying";
  const status = () => otaStatus(otaState(), checking());
  const looking = () => checking() || otaState().checking;
  // The page is about to go: nothing else is asked for. A look under way holds up only another look: the app takes
  // Update and Reset during one, and one starts by itself after every launch.
  const leaving = () => applying() || resetting();
  /** What Reset would lose, while its row asks; "" when it does not. */
  const [losing, setLosing] = createSignal("", { ownedWrite: true });
  let resetButton: HTMLButtonElement | undefined;
  let cancelButton: HTMLButtonElement | undefined;
  const askingReset = () => losing() !== "";
  // Kept true while it asks. Nothing to lose any more, the row is itself again; the focus it held goes back to Reset.
  createEffect(askingReset, (asking) => {
    if (!asking) return;
    cancelButton?.focus({ preventScroll: true });
    const clock = setInterval(() => !resetting() && setLosing(mobileOtaResetLoss()), OTA_RETRY_MS);
    return () => {
      clearInterval(clock);
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (!at || at === document.body) resetButton?.focus({ preventScroll: true });
      });
    };
  });

  const check = async () => {
    if (looking() || leaving()) return;
    setWhy("");
    setChecking(true);
    await checkMobileOta().finally(() => setChecking(false));
  };
  const update = () => {
    if (leaving() || otaWaiting()) return;
    setWhy("");
    setLosing("");
    void updateMobileOta();
  };
  const reset = async (anyway = false) => {
    if (leaving()) return;
    setWhy("");
    // Its row says what it would lose: never the same said twice, of Update under it.
    forgetMobileOtaWait();
    const loss = anyway ? "" : mobileOtaResetLoss();
    if (loss) return void setLosing(loss);
    setResetting(true);
    // Taken, the page loads again: the button waits until it does.
    if (await resetMobileOta().catch(() => false)) return;
    setResetting(false);
    setLosing("");
    setWhy(t("settings.mobileOtaSection.couldntReset"));
  };

  return (
    <LSection find={MOBILE_APP} name={said(MOBILE_APP)} note={t("settings.settings.device")} class="upa" data={{ "data-mobile-ota": otaState().usingOta ? "updated" : "built-in" }}>
      <LRows>
        <LRow find="Status" name={t("settingsInline.updates.status")} value={<span role="status">{status().words}</span>} fault={status().fault} />
        <Show when={otaState().channel === "redpill"}>
          <LRow find="Release track" name={t("settings.updates.releaseTrack")} value="Redpill" />
        </Show>
        <Show when={otaState().usingOta}>
          <LRow
            find={BUILT_IN} name={said(BUILT_IN)}
            line={askingReset() ? <span role="alert">{losing()}</span> : undefined}
            end={
              <Show
                when={askingReset()}
                fallback={
                  <button ref={(el) => (resetButton = el)} type="button" class="u-btn" data-ota="reset" aria-label={t("settings.mobileOtaSection.resetBuiltVersion")} aria-disabled={leaving() ? "true" : undefined} aria-busy={resetting() ? "true" : undefined} onClick={() => void reset()}>
                    {t("settingsInline.settings.reset")}
                  </button>
                }
              >
                <button ref={(el) => (cancelButton = el)} type="button" class="u-btn" data-ota="reset-cancel" aria-disabled={leaving() ? "true" : undefined} onClick={() => !leaving() && setLosing("")}>
                  {t("settingsInline.form.cancel")}
                </button>
                <button type="button" class="u-btn danger" data-ota="reset-anyway" aria-disabled={leaving() ? "true" : undefined} aria-busy={resetting() ? "true" : undefined} onClick={() => void reset(true)}>
                  {t("settings.mobileOtaSection.resetAnyway")}
                </button>
              </Show>
            }
          />
        </Show>
      </LRows>
      <LActs>
        <Show when={otaState().staged}>
          <button type="button" class={["u-btn", { pri: !props.beside }]} data-ota="update" aria-label={applying() ? t("settings.mobileOtaSection.updatingMobileApp") : t("settings.mobileOtaSection.updateNowMobileApp")} aria-disabled={leaving() || otaWaiting() ? "true" : undefined} aria-busy={applying() ? "true" : undefined} onClick={update}>
            {applying() ? t("settings.mobileOtaSection.updating") : t("settings.mobileOtaSection.updateNow")}
          </button>
        </Show>
        <button type="button" class="u-btn" data-ota="check" aria-disabled={looking() || leaving() ? "true" : undefined} aria-busy={looking() ? "true" : undefined} onClick={() => void check()}>
          {t("settings.mobileOtaSection.checkNow")}
        </button>
        <Show when={otaWaiting()} fallback={<Why why={why() || (otaPrompt().phase === "failed" ? t("settings.mobileOtaSection.couldntUpdate") : "")} />}>
          {(held) => (
            <p class="u-note mota-wait" role="alert">
              {OTA_WAIT_WORDS[held()]}
            </p>
          )}
        </Show>
      </LActs>
    </LSection>
  );
}
