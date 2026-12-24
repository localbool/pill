// Rename and icon (Sidebar Pages S4, Surface 3): a View's or a pin's sidebar title (one line, at most 60) and its
// icon, one of the kit's 24 strokes, picked from a grid (never an emoji, never a picture). Saved together, once.

import { For, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { Field } from "../kit/Field";
import { toast } from "../kit/Toast";
import { ICON_NAMES } from "../sidebar-pages/icons";
import { ViewIcon } from "./SidebarSlot";
import { iconOf, renameOf, titleOf, VIEW_TITLE_MOST, type ViewRow } from "./model";
import { renameView } from "./commands";

/** An icon's name as a person reads it: `git-pull-request` is "Git pull request". */
export const iconWords = (name: string): string => {
  const w = name.replace(/-/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

export function RenameSheet(props: { open: boolean; view: ViewRow; onClose: () => void }): JSX.Element {
  const [title, setTitle] = createSignal(titleOf(props.view));
  const [icon, setIcon] = createSignal(iconOf(props.view, ICON_NAMES));
  const [why, setWhy] = createSignal("");
  const save = () => {
    // Only an icon picked here is sent: one stored off the list (or none) stays as it is on a title-only rename.
    const i = icon() !== iconOf(props.view, ICON_NAMES) ? icon() : null;
    // A refusal is said here, the sheet and the words kept.
    const r = renameOf(title(), props.view.title, i);
    if ("why" in r) return void setWhy(r.why);
    if (!r.send) return props.onClose();
    // Saved at once (OPT-1): the new name is drawn before the hub answers, so the sheet closes now. A refusal turns
    // the toast to a fault, in plain words, as the old name comes back.
    const done = renameView(props.view.id, r.send);
    props.onClose();
    const id = toast("Saved");
    void done.then((d) => {
      if (!d.ok) toast({ id, text: d.why, tone: "fault" });
    });
  };
  return (
    <Sheet
      open={props.open}
      title="Rename"
      onClose={props.onClose}
      class="vw-sheet vw-rename"
      initialFocus=".vw-rename input"
      foot={
        <>
          <Btn onClick={props.onClose}>Cancel</Btn>
          <Btn kind="pri" onClick={save}>
            Save
          </Btn>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Name" value={title()} onInput={(v) => (setTitle(v.slice(0, VIEW_TITLE_MOST)), setWhy(""))} error={why() || undefined} required />
      </form>
      <fieldset class="vw-icons">
        <legend>Icon</legend>
        <div class="vw-igrid" role="radiogroup" aria-label="Icon">
          <For each={ICON_NAMES as string[]}>
            {(name) => (
              <button type="button" class="vw-ibtn" role="radio" aria-checked={icon() === name ? "true" : "false"} aria-label={iconWords(name)} title={iconWords(name)} onClick={() => setIcon(name)}>
                <ViewIcon name={name} />
              </button>
            )}
          </For>
        </div>
      </fieldset>
    </Sheet>
  );
}
