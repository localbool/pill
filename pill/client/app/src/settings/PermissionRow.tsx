// The one permission row (rulings 17 and 18; the unified Settings chapter, "The permission row"): computer use's
// permissions, File access's drives and folders in Settings, the same drives inside Files, and the thread's recovery
// card. The row takes its words as data (`kit/permission.ts`: `placeSays`, `cuaSays`), so one component draws both
// vocabularies: "Allowed", "Needs access", "Can't be read", "Not connected" for a place; "Granted", "Needed", "Not
// granted", "Checking", "Restart required" for computer use.
//
// Anatomy, in reading order: one icon (never in the fault colour), the name, one line of what it lets Pill do, an
// optional detail (a path is in the code face), the state word alone, at most one grey pill that answers a press, and
// after a failed press one line with a 16px fault mark. Needing a permission is never red.
//
// Layout: one grid, each row a subgrid, so every state word starts on one edge and every pill ends on one. Under 520px of the
// list's own width (a container query, so a narrow desktop column and the phone get the same row) the list is one
// panel, the word sits at the end of the name's line and the pill goes under the words.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { Fold } from "../kit/Fold";
import { StateWord } from "../kit/Health";
import type { PermissionSays } from "../kit/permission";
import "../kit/frame";
import { PressPill } from "./Form";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

export interface PermissionItem {
  /** Stable across redraws: the permission's id, the drive's id. */
  id: string;
  name: string;
  says: PermissionSays;
  /** One more line: a path (in the code face, `code`), or the system's own hint. */
  detail?: string;
  code?: boolean;
  /** Its steps are offered here though the list is not Files' full form (macOS 27.3's, which has no switch). */
  how?: boolean;
  /** Why the last press did not work, in plain words. */
  why?: string;
  /** What the pill does. Left out, the row has no pill even where its words offer one. */
  onPress?: () => unknown;
}

export function PermissionRow(props: { item: PermissionItem; full?: boolean }): JSX.Element {
  const s = () => props.item.says;
  return (
    <li class="u-perm" data-id={props.item.id}>
      <Ic i={s().icon} class="u-ic" />
      <span class="u-perm-t">
        <span class="u-perm-n" title={props.item.name}>
          {props.item.name}
        </span>
        <span class="u-perm-s">{props.full && s().text ? s().text : s().line}</span>
        <Show when={props.item.detail}>
          <span class={props.item.code ? "u-perm-d code" : "u-perm-d"}>{props.item.detail}</span>
        </Show>
        {/* one thing left to do is no list: said as it is, never folded or numbered */}
        <Show when={props.item.how && s().steps.length === 1}>
          <span class="u-perm-d">{s().steps[0]}</span>
        </Show>
      </span>
      <StateWord word={s().word} stands={s().stands} fault={props.full && s().fault} />
      <Show when={props.item.onPress && s().press}>
        {(p) => (
          <span class="u-perm-a">
            <PressPill label={p().label} name={p().name} after={p().after} busy={p().busy} onPress={() => props.item.onPress!()} />
          </span>
        )}
      </Show>
      <Show when={props.full ? s().steps.length > 0 : props.item.how && s().steps.length > 1}>
        <div class="u-perm-how">
          <Fold summary={t("settingsInline.permissionRow.howAllow")}>
            <ol class="u-perm-steps">
              <For each={s().steps}>{(step) => <li>{step}</li>}</For>
            </ol>
          </Fold>
        </div>
      </Show>
      <Show when={props.item.why}>
        <p class="u-perm-why" role="alert">
          <Ic i="i-fault" class="u-ic" />
          <span>{props.item.why}</span>
        </p>
      </Show>
    </li>
  );
}

/**
 * A list of permission rows. `lead`: the line under its section's title while a row can be fixed in System Settings
 * (`leadLine`; macOS only). `full`: Files' form, the whole sentence and the steps under "How to allow it".
 */
export function PermissionList(props: { label: string; items: readonly PermissionItem[]; lead?: string; full?: boolean; class?: string }): JSX.Element {
  return (
    <div class={props.class ? `u-perms u-kit ${props.class}` : "u-perms u-kit"}>
      <Show when={props.lead}>
        <p class="u-perm-lead">{props.lead}</p>
      </Show>
      <ul class="u-perm-list" aria-label={props.label}>
        {/* Keyed by id: a refresh that maps the wire to new items keeps each row, its pill's word and its focus. */}
        <For each={props.items} keyed={(i: PermissionItem) => i.id}>
          {(item) => <PermissionRow item={item()} full={props.full} />}
        </For>
      </ul>
    </div>
  );
}
