// Settings → General, "Applications": Pill's AppImage in a Linux desktop's applications menu
// (`shell/desktopAppImage.ts`). Drawn only while Pill runs from its own AppImage (`appImage`), above "Menu bar &
// shortcut"; nowhere else.
//
// Its rows say what the menu opens and where this window runs from, and the section's one action is the next step: Add,
// Restart, Retry, Replace (a newer copy over an older one, never the other way), or Remove. Removing takes the entry and
// its icon alone, so it asks nothing first: a toast with Undo. A path never loses its file's name (`appimage.css`), and
// on the phone's frame it is the row's second line, as a reason is: neither is ever cut there.
//
// A copy no older than this one that is there and in no menu (after Remove, for one) is not replaced: Add gives it its
// entry back.

import { Match, Show, Switch, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { plainVersion } from "../fleet/words";
import { size } from "../kit/say";
import { toast } from "../kit/Toast";
import { phone } from "../route";
import { useAppImageSteps } from "../shell/AppImagePrompt";
import { appImage } from "../shell/appImage";
import { askAppImage } from "../shell/appImageShell";
import { addingPct, folderOf, pathParts, reasonWords, tilde } from "../shell/desktopAppImage";
import type { AppImageState } from "../shell/desktopAppImage";
import { LRow, LRows, LSection } from "./DetailParts";
import type { LAction } from "./DetailParts";
import { APPLICATIONS } from "./find";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { said } from "./findWords";

/** Whether Settings → General draws the section here (its search finds it then). */
export const appImageOffered = (): boolean => appImage() !== null;

export function DesktopIntegrationSection(): JSX.Element {
  return <Show when={appImage()}>{(s) => <Applications s={s()} />}</Show>;
}

/** A copy of a path cut in parts is the path, on one line. */
function copyWhole(e: ClipboardEvent): void {
  const words = String(getSelection() ?? "").replace(/\s*\n\s*/g, "");
  if (!words || !e.clipboardData) return;
  e.clipboardData.setData("text/plain", words);
  e.preventDefault();
}

function PathRow(props: { name: string; path: string; home: string }): JSX.Element {
  const shown = () => tilde(props.path, props.home);
  const parts = () => pathParts(shown());
  return (
    <Show
      when={phone()}
      fallback={
        <LRow
          name={props.name}
          value={
            <span class="apl-p" title={props.path} dir="ltr" onCopy={copyWhole}>
              <span class="apl-f">{parts().folder}</span>
              <Show when={parts().name}>
                <span>{parts().name}</span>
              </Show>
              <span class="apl-e">{parts().end}</span>
            </span>
          }
        />
      }
    >
      <LRow
        name={props.name}
        line={
          <bdi class="apl-l" title={props.path} dir="ltr">
            {shown()}
          </bdi>
        }
      />
    </Show>
  );
}

function Applications(props: { s: AppImageState }): JSX.Element {
  const steps = useAppImageSteps();
  const s = () => props.s;
  // The menu may have been changed since by another program, or by hand.
  onSettled(() => void askAppImage((a) => a.getState()));
  const refused = () => void toast({ text: t("settings.desktopIntegrationSection.somethingWentWrong"), tone: "fault" });
  const undo = async () => {
    if (!(await askAppImage((a) => a.undoRemove()))) refused();
  };
  const remove = async () => {
    const at = tilde(folderOf(s().canonical_path), s().home);
    if (!(await askAppImage((a) => a.remove()))) return refused();
    toast({ id: "app-image", text: t("settings.desktopIntegrationSection.removedApplications"), subtitle: t("settings.desktopIntegrationSection.pillStays", { at }), data: { appimage: "removed" }, action: { label: t("settingsInline.desktopIntegrationSection.undo"), undo: true, run: undo } });
  };
  // `add: false`: a label that begins with "Add" is not read as one more of a list, which the phone draws as a last row.
  const act = (label: string, onPress: () => void): LAction => ({ label, onPress, add: false, disabled: steps.waits() });
  const action = (): LAction | undefined => {
    switch (s().state) {
      case "not_added":
        return act(t("settings.desktopIntegrationSection.addApplications"), steps.add);
      case "error":
        return act(t("settings.updates.retry"), steps.add);
      case "restart_pending":
        return act(t("settings.updates.restart"), steps.restart);
      case "other_copy":
        return s().can_replace ? act(t("settings.desktopIntegrationSection.replace"), steps.add) : undefined;
      case "added":
        return { ...act(t("settings.desktopIntegrationSection.removeApplications"), () => void remove()), disabled: false };
      default:
        return undefined;
    }
  };
  const moving = () => s().state === "adding" || s().state === "restarting";
  const pct = () => (s().state === "adding" ? addingPct(s()) : null);
  const label = () => (s().state === "adding" ? t("settingsInline.desktopIntegrationSection.adding") : t("settings.updates.restarting"));
  const Menu = (at: { value: string }) => <LRow find="Applications menu" name={t("settings.desktopIntegrationSection.applicationsMenu")} value={at.value} />;
  const Path = (at: { name: string; path: string }) => <PathRow name={at.name} path={at.path} home={s().home} />;
  const VersionThere = () => <LRow find="Version there" name={t("settings.desktopIntegrationSection.versionThere")} value={<span class="num">{plainVersion(s().other_version) || t("settings.desktopIntegrationSection.unknown")}</span>} />;
  const ThisVersion = () => <LRow find="This version" name={t("settings.desktopIntegrationSection.version")} value={<span class="num">{plainVersion(s().current_version)}</span>} />;
  /** The copy that is there, beside the one this window is. */
  const Copies = () => (
    <>
      <Path name={t("settings.desktopIntegrationSection.location")} path={s().canonical_path} />
      <VersionThere />
      <Path name={t("settings.desktopIntegrationSection.running")} path={s().running_from} />
      <ThisVersion />
    </>
  );
  return (
    <LSection find={APPLICATIONS} name={said(APPLICATIONS)} note={phone() ? undefined : t("settings.settings.device")} class={moving() ? "apl-s upa upu upd" : "apl-s"} data={{ "data-applications": s().state }} action={action()}>
      <Show when={moving()}>
        <div class="upg" data-progress data-state="rolling">
          <div class="upg-h">
            <span class="upg-n">{label()}</span>
            <Show when={pct() !== null}>
              <span class="upg-p num" data-pct>{`${pct()}%`}</span>
            </Show>
          </div>
          <span
            class={pct() === null ? "pfm ind" : "pfm"}
            role="progressbar"
            aria-label={label()}
            aria-valuemin={pct() === null ? undefined : "0"}
            aria-valuemax={pct() === null ? undefined : "100"}
            aria-valuenow={pct() === null ? undefined : String(pct())}
          >
            <span style={pct() === null ? undefined : { width: `${pct()}%` }} />
          </span>
        </div>
      </Show>
      <Show when={s().state !== "restarting"}>
        <LRows>
          <Switch>
            <Match when={s().state === "adding"}>
              <Path name={t("settings.desktopIntegrationSection.location")} path={s().canonical_path} />
            </Match>
            <Match when={s().state === "not_added"}>
              <Menu value={t("settingsInline.desktopIntegrationSection.notAdded")} />
              <Switch>
                <Match when={s().copy_there}>
                  <Copies />
                </Match>
                <Match when={s().move_mode === "in_place"}>
                  <Path name={t("settings.desktopIntegrationSection.location")} path={s().canonical_path} />
                </Match>
                <Match when={true}>
                  <Path name={t("settings.desktopIntegrationSection.running")} path={s().running_from} />
                  <Path name={s().move_mode === "move" ? t("settings.desktopIntegrationSection.moves") : t("settings.desktopIntegrationSection.copies")} path={s().canonical_path} />
                </Match>
              </Switch>
            </Match>
            <Match when={s().state === "restart_pending"}>
              <Menu value={t("settingsInline.nodeSpotlightModel.added")} />
              <LRow find="Restart" name={t("settings.updates.restart")} value={t("settings.desktopIntegrationSection.pending")} />
              <Path name={t("settings.desktopIntegrationSection.running")} path={s().running_from} />
            </Match>
            <Match when={s().state === "added"}>
              <Menu value={t("settingsInline.nodeSpotlightModel.added")} />
              <Path name={t("settings.desktopIntegrationSection.location")} path={s().canonical_path} />
            </Match>
            <Match when={s().state === "other_copy"}>
              <Menu value={t("settingsInline.nodeSpotlightModel.added")} />
              <Copies />
            </Match>
            <Match when={s().state === "external"}>
              <Menu value={t("settings.desktopIntegrationSection.externallyManaged")} />
              <Show when={s().external_entry}>{(name) => <Path name={t("settings.desktopIntegrationSection.menuEntry")} path={name()} />}</Show>
              <Path name={t("settings.desktopIntegrationSection.location")} path={s().running_from} />
            </Match>
            <Match when={s().state === "error"}>
              {/* A try to replace an older copy that failed leaves that one in the menu, as it was. */}
              <Menu value={s().other_copy ? t("settings.desktopIntegrationSection.notReplaced") : t("settingsInline.desktopIntegrationSection.notAdded")} />
              <Show when={phone()} fallback={<LRow find="Reason" name={t("settingsInline.updates.reason")} value={<span role="alert">{reasonWords(s())}</span>} fault />}>
                <LRow find="Reason" name={t("settingsInline.updates.reason")} line={<span role="alert">{reasonWords(s())}</span>} lineFault />
              </Show>
              <Show when={s().error_code === "no_space" && s().bytes_needed !== null}>
                <LRow find="Needed" name={t("settings.desktopIntegrationSection.needed")} value={<span class="num">{size(s().bytes_needed)}</span>} />
                <LRow find="Free" name={t("settings.desktopIntegrationSection.free")} value={<span class="num">{size(s().bytes_free)}</span>} />
              </Show>
              <Show when={s().other_copy}>
                <VersionThere />
                <ThisVersion />
              </Show>
            </Match>
          </Switch>
        </LRows>
      </Show>
      {steps.confirm()}
    </LSection>
  );
}
