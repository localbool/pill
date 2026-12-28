// Rename and icon (Sidebar Pages S4, Surface 3): a View's or a pin's sidebar title (one line, at most 60) and its
// icon, one of the kit's strokes picked from a grid; where the hub keeps icons of a View's own, a brand's mark or the
// member's own file too (`IconChoice`). Never an emoji. Saved together, once.

import { For, Show, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { Field } from "../kit/Field";
import { toast } from "../kit/Toast";
import { ICON_NAMES } from "../sidebar-pages/icons";
import { ViewIcon, viewBadges } from "./ViewIcon";
import { IconChoice } from "./IconChoice";
import { iconOf, iconWords, ownIconChange, renameOf, titleOf, VIEW_TITLE_MOST, type ViewRow } from "./model";
import { renameView } from "./commands";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";
import "./icon-choice.css";

export function RenameSheet(props: { open: boolean; view: ViewRow; onClose: () => void }): JSX.Element {
  // As the sheet opened, which is what was changed here is told from: a name or an icon an agent gives the View meanwhile
  // is never put back by a save that did not touch it.
  const was = untrack(() => ({ id: props.view.id, title: props.view.title, shown: titleOf(props.view), icon: iconOf(props.view, ICON_NAMES), own: props.view.own }));
  const [title, setTitle] = createSignal(was.shown);
  const [icon, setIcon] = createSignal(was.icon);
  const [own, setOwn] = createSignal(was.own);
  const [why, setWhy] = createSignal("");
  /** A picture is on its way to the hub: Save waits, or it would close without it. */
  const [sending, setSending] = createSignal(false);
  const waits = () => viewBadges() && sending();
  const save = () => {
    if (waits()) return;
    // Only an icon picked here is sent: one stored off the list (or none) stays as it is on a title-only rename.
    const i = icon() !== was.icon ? icon() : null;
    // A refusal is said here, the sheet and the words kept.
    const r = renameOf(title(), was.title, i);
    if ("why" in r) return void setWhy(r.why);
    const mine = viewBadges() ? ownIconChange(was.own, own()) : null;
    const change = r.send || mine ? { ...r.send, ...(mine ? { custom_icon: mine } : {}) } : null;
    if (!change) return props.onClose();
    // Saved at once (OPT-1): the new name is drawn before the hub answers, so the sheet closes now. A refusal turns
    // the toast to a fault, in plain words, as the old name comes back.
    const done = renameView(was.id, change);
    props.onClose();
    const id = toast(t("views.rename.saved"));
    void done.then((d) => {
      if (!d.ok) toast({ id, text: d.why, tone: "fault" });
    });
  };
  return (
    <Sheet
      open={props.open}
      title={t("views.pinned.rename")}
      onClose={props.onClose}
      class="vw-sheet vw-rename"
      initialFocus=".vw-rename input"
      foot={
        <>
          <Btn onClick={props.onClose}>{t("views.cancel")}</Btn>
          <Btn kind="pri" disabled={waits()} onClick={save}>
            {t("views.rename.save")}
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
        <Field label={t("views.rename.name")} value={title()} onInput={(v) => (setTitle(v.slice(0, VIEW_TITLE_MOST)), setWhy(""))} error={why() || undefined} required />
      </form>
      <Show
        when={viewBadges()}
        fallback={
          <fieldset class="vw-icons">
            <legend>{t("views.icon.icon")}</legend>
            <div class="vw-igrid" role="radiogroup" aria-label={t("views.icon.icon")}>
              <For each={ICON_NAMES as string[]}>
                {(name) => (
                  <button type="button" class="vw-ibtn" role="radio" aria-checked={icon() === name ? "true" : "false"} aria-label={iconWords(name)} title={iconWords(name)} onClick={() => setIcon(name)}>
                    <ViewIcon name={name} />
                  </button>
                )}
              </For>
            </div>
          </fieldset>
        }
      >
        <IconChoice icon={icon()} own={own()} onIcon={(name) => (setIcon(name), setOwn(null))} onOwn={setOwn} onBusy={setSending} />
      </Show>
    </Sheet>
  );
}
