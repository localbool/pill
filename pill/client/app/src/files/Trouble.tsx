// What Files shows of a place it cannot read (spec 7.6, rulings 17 and 18; slice F8). Two forms, one set of words:
//
// - A drive in the root's "Locations" that needs access, can't be read or is not connected is the one permission row
//   Settings draws under File access (`settings/PermissionRow.tsx`, its words from `kit/permission.ts`: `placeSays`),
//   in its full form: the state word, the sentence that names the machine and the program holding the grant, the
//   steps under "How to allow it", and "Check again". The same drive reads the same in both places.
// - A folder or a file whose read failed (the drive went, the system refused) is the calm block in the folder's place:
//   its icon, a title, one sentence, the steps, "Check again" and the way back to Locations. Never red: only "Can't be
//   read" takes the fault colour, on its word (the one place Files uses it).
//
// "Check again" reads "Checking" and is busy until the answer, or 15 seconds (the shared press pill's model).

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn } from "../kit/Button";
import { Fold } from "../kit/Fold";
import type { Machine } from "../kit/permission";
import { PermissionList } from "../settings/PermissionRow";
import type { PermissionItem } from "../settings/PermissionRow";
import { PressPill } from "../settings/Form";
import { Ic } from "../ui";
import { MidPath } from "./MidPath";
import { driveSays } from "./explorer";
import type { Trouble, Volume } from "./explorer";
import "../i18n/catalogs/en/filesScreen";
import { t as tr } from "../i18n/t";
import { noteAfter } from "../i18n/join";

/** A drive as the shared permission row draws it: its id, its name, the words `placeSays` gives, its mount path. */
export function driveItem(v: Volume, machine: Machine, onCheck?: () => unknown, busy = false): PermissionItem {
  return {
    id: v.id,
    name: v.name,
    says: driveSays(v, machine, busy),
    detail: v.kind === "home" ? undefined : v.path,
    code: true,
    onPress: onCheck,
  };
}

/** Drives that need access, can't be read or are not connected, on the shared permission row (Files' full form). */
export function DriveTrouble(props: { label: string; volumes: readonly Volume[]; machine: Machine; onCheck: (v: Volume) => unknown; class?: string }): JSX.Element {
  return <PermissionList label={props.label} full class={props.class ? `fx-perm ${props.class}` : "fx-perm"} items={props.volumes.map((v) => driveItem(v, props.machine, () => props.onCheck(v)))} />;
}

/**
 * The block in a folder's place, or the reader's, when it cannot be read. `onCheck` reads again (fresh): the press
 * pill says "Checking" until it answers. `onLocations` goes back to the root. On the phone the block holds one action:
 * "Check again" when there is something to check, else "Locations".
 */
export function TroubleBlock(props: { trouble: Trouble; path?: string; phone?: boolean; onCheck?: () => unknown; onLocations?: () => void; titleId?: string }): JSX.Element {
  const t = () => props.trouble;
  const showLocations = () => !!props.onLocations && !(props.phone && props.onCheck);
  return (
    <section class="fx-block" data-fault={t().fault ? "true" : undefined} aria-labelledby={props.titleId}>
      <Ic i={t().icon} class="u-ic fx-block-i" />
      <div class="fx-block-t">
        <h2 id={props.titleId}>{t().title}</h2>
        <p>
          <span class="fx-word" data-fault={t().fault ? "true" : undefined}>
            {t().word}
          </span>
          <span class="sr">{noteAfter("", "")}</span>
          {t().sentence}
        </p>
        <Show when={props.path}>{(p) => <MidPath path={p()} class="fx-block-p" />}</Show>
        <Show when={t().steps.length > 0}>
          <Fold summary={tr("filesScreen.place.howToAllowIt")} open>
            <ol class="fx-steps">
              <For each={t().steps}>{(s) => <li>{s}</li>}</For>
            </ol>
          </Fold>
        </Show>
        <div class="fx-block-a">
          <Show when={props.onCheck}>{(check) => <PressPill label={tr("filesScreen.goTo.checkAgain")} busy={tr("filesScreen.goTo.checking")} onPress={() => check()()} />}</Show>
          <Show when={showLocations()}>
            <Btn kind={props.onCheck ? "quiet" : ""} onClick={() => props.onLocations?.()}>
              {tr("filesScreen.locations")}
            </Btn>
          </Show>
        </div>
      </div>
    </section>
  );
}
