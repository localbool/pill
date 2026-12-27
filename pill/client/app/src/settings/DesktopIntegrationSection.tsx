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
  const refused = () => void toast({ text: "Something went wrong", tone: "fault" });
  const undo = async () => {
    if (!(await askAppImage((a) => a.undoRemove()))) refused();
  };
  const remove = async () => {
    const at = tilde(folderOf(s().canonical_path), s().home);
    if (!(await askAppImage((a) => a.remove()))) return refused();
    toast({ id: "app-image", text: "Removed from Applications", subtitle: `Pill stays in ${at}`, data: { appimage: "removed" }, action: { label: "Undo", undo: true, run: undo } });
  };
  // `add: false`: a label that begins with "Add" is not read as one more of a list, which the phone draws as a last row.
  const act = (label: string, onPress: () => void): LAction => ({ label, onPress, add: false, disabled: steps.waits() });
  const action = (): LAction | undefined => {
    switch (s().state) {
      case "not_added":
        return act("Add to Applications", steps.add);
      case "error":
        return act("Retry", steps.add);
      case "restart_pending":
        return act("Restart", steps.restart);
      case "other_copy":
        return s().can_replace ? act("Replace", steps.add) : undefined;
      case "added":
        return { ...act("Remove from Applications", () => void remove()), disabled: false };
      default:
        return undefined;
    }
  };
  const moving = () => s().state === "adding" || s().state === "restarting";
  const pct = () => (s().state === "adding" ? addingPct(s()) : null);
  const label = () => (s().state === "adding" ? "Adding" : "Restarting");
  const Menu = (at: { value: string }) => <LRow name="Applications menu" value={at.value} />;
  const Path = (at: { name: string; path: string }) => <PathRow name={at.name} path={at.path} home={s().home} />;
  const VersionThere = () => <LRow name="Version there" value={<span class="num">{plainVersion(s().other_version) || "Unknown"}</span>} />;
  const ThisVersion = () => <LRow name="This version" value={<span class="num">{plainVersion(s().current_version)}</span>} />;
  /** The copy that is there, beside the one this window is. */
  const Copies = () => (
    <>
      <Path name="Location" path={s().canonical_path} />
      <VersionThere />
      <Path name="Running from" path={s().running_from} />
      <ThisVersion />
    </>
  );
  return (
    <LSection name={APPLICATIONS} note={phone() ? undefined : "This device"} class={moving() ? "apl-s upa upu upd" : "apl-s"} data={{ "data-applications": s().state }} action={action()}>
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
              <Path name="Location" path={s().canonical_path} />
            </Match>
            <Match when={s().state === "not_added"}>
              <Menu value="Not added" />
              <Switch>
                <Match when={s().copy_there}>
                  <Copies />
                </Match>
                <Match when={s().move_mode === "in_place"}>
                  <Path name="Location" path={s().canonical_path} />
                </Match>
                <Match when={true}>
                  <Path name="Running from" path={s().running_from} />
                  <Path name={s().move_mode === "move" ? "Moves to" : "Copies to"} path={s().canonical_path} />
                </Match>
              </Switch>
            </Match>
            <Match when={s().state === "restart_pending"}>
              <Menu value="Added" />
              <LRow name="Restart" value="Pending" />
              <Path name="Running from" path={s().running_from} />
            </Match>
            <Match when={s().state === "added"}>
              <Menu value="Added" />
              <Path name="Location" path={s().canonical_path} />
            </Match>
            <Match when={s().state === "other_copy"}>
              <Menu value="Added" />
              <Copies />
            </Match>
            <Match when={s().state === "external"}>
              <Menu value="Externally managed" />
              <Show when={s().external_entry}>{(name) => <Path name="Menu entry" path={name()} />}</Show>
              <Path name="Location" path={s().running_from} />
            </Match>
            <Match when={s().state === "error"}>
              {/* A try to replace an older copy that failed leaves that one in the menu, as it was. */}
              <Menu value={s().other_copy ? "Not replaced" : "Not added"} />
              <Show when={phone()} fallback={<LRow name="Reason" value={<span role="alert">{reasonWords(s())}</span>} fault />}>
                <LRow name="Reason" line={<span role="alert">{reasonWords(s())}</span>} lineFault />
              </Show>
              <Show when={s().error_code === "no_space" && s().bytes_needed !== null}>
                <LRow name="Needed" value={<span class="num">{size(s().bytes_needed)}</span>} />
                <LRow name="Free" value={<span class="num">{size(s().bytes_free)}</span>} />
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
