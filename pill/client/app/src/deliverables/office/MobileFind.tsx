// An Office editor's Find and replace on a phone held upright, as a phone's Docs, Sheets and Slides draw it: the top bar
// becomes the Find (✕, the field with its count inside it, the previous and next match, the options), and the bottom
// bar becomes the Replace row over the keys (the words to put, Replace, All) while the file can be edited. The surface
// lends both places (`host.findBarMount`, `host.findFootMount`); the editor keeps its own state and its own words, and
// each part keeps the editor's class names (`.dlv-docfind`, `.dlv-ss-find`, `.dlv-sp-find`), so the one Find is found
// as it is on a desktop. The look is office.css's `.dlv-mfind`, one for the three editors.
//
// On a short, wide surface (a phone on its side, a low split: `isShortWide`) there is no bottom place (`footMount` is
// null): the Replace stands in the same bar, after the Find. Under 720px of bar it is folded behind a chevron, as the
// desktop's own is; its field stays in the keys' reach, and unfolds as they land in it (Tab), or as an editor asks
// (`unfoldReplace`: Ctrl+H with nothing typed yet, whose keys stay in Find).

import { For, Show, createEffect, createSignal } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { Menu, MenuCheckboxItem, MenuContent, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/solid/menu";
import { Ic } from "../../ui";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** A Find option the ⋯ menu checks on and off (Match case, Entire cell, Formulas). */
export interface MobileFindCheck {
  id: string;
  label: string;
  checked: boolean;
  set: (on: boolean) => void;
}

/** A choice of one among the ⋯ menu's options (a workbook's This sheet, All sheets). */
export interface MobileFindRadio {
  label: string;
  value: string;
  items: readonly { id: string; label: string }[];
  set: (value: string) => void;
}

/** The Replace row's part: drawn only while the file can be edited. */
export interface MobileFindReplace {
  value: string;
  onInput: (value: string) => void;
  /** Enter in the field: the editor's own Replace (one per press). */
  onEnter: (e: KeyboardEvent) => void;
  onOne: () => void;
  onAll: () => void;
  oneOff: boolean;
  allOff: boolean;
  busy?: boolean;
  /** Why Replace is held, when it is (a match that may not be written). */
  oneTitle?: string;
  readOnly?: boolean;
  ref?: (el: HTMLInputElement) => void;
  inputClass: string;
  /** A quiet token before the buttons (a document's `2 kept`), drawn only when it says something. */
  note?: JSX.Element;
}

export interface MobileFindProps {
  /** The top bar's place and the bottom bar's (`host.findBarMount()`, `host.findFootMount()`); with no foot, Replace is in the bar. */
  barMount: HTMLElement;
  footMount: HTMLElement | null;
  /** The editor's own class for its Find (`dlv-docfind`), its field's, and its count's. */
  findClass: string;
  inputClass: string;
  countClass: string;
  label: string;
  barRef?: (el: HTMLDivElement) => void;
  footRef?: (el: HTMLDivElement | undefined) => void;
  inputRef: (el: HTMLInputElement) => void;
  query: string;
  onQuery: (value: string) => void;
  /** A key in the Find field (Enter steps, Shift+Enter steps back): the editor's own. */
  onFindKey: (e: KeyboardEvent) => void;
  /** A key anywhere in either bar (Escape closes; an editor's own find keys): the editor's own. */
  onKey: (e: KeyboardEvent) => void;
  count: string;
  canStep: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  checks: readonly MobileFindCheck[];
  radio?: MobileFindRadio;
  /** An option is set away from its default: the ⋯ says so. */
  optionsSet: boolean;
  replace?: MobileFindReplace;
  /**
   * Find and replace asked for (an editor's Ctrl+H), counted up each time while the bar is open: each count over 0
   * unfolds the Replace, folded by its chevron since or not. 0, or left out: Find alone, the Replace as it stands.
   */
  unfoldReplace?: number;
}

export default function MobileFind(props: MobileFindProps): JSX.Element {
  const check = () => (
    <MenuItemIndicator class="dlv-mfind-check" keepMounted>
      <Ic i="i-check" class="ic s" />
    </MenuItemIndicator>
  );
  /** The bar's own Replace, unfolded (a bar under 720px; a wider one always shows it). */
  const [unfolded, setUnfolded] = createSignal(false, { ownedWrite: true });
  const inBar = () => !!props.replace && !props.footMount;
  createEffect(
    () => props.unfoldReplace ?? 0,
    (asked) => {
      if (asked > 0) setUnfolded(true);
    },
  );
  let findField: HTMLInputElement | undefined;
  let replaceGroup: HTMLDivElement | undefined;
  /** The chevron: folding the Replace with the keys still in it (Safari's press moves no focus) gives them to Find. */
  const fold = () => {
    const open = !unfolded();
    if (!open && replaceGroup?.contains(replaceGroup.ownerDocument.activeElement)) findField?.focus({ preventScroll: true });
    setUnfolded(open);
  };
  /** The words to put, Replace and All: one after the other, in the bottom bar or in the top one. */
  const replaceParts = () => (
    <>
      <input
        ref={(el) => props.replace?.ref?.(el)}
        class={`dlv-input dlv-mfind-by ${props.replace!.inputClass}`}
        type="text"
        dir="auto"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="done"
        placeholder={t("deliverables.find.replaceWith")}
        aria-label={t("deliverables.find.replaceWith")}
        readonly={props.replace!.readOnly}
        onFocus={() => setUnfolded(true)}
        value={props.replace!.value}
        onInput={(e) => props.replace!.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") props.replace!.onEnter(e);
        }}
      />
      {props.replace!.note}
      <button type="button" class="dlv-btn dlv-mfind-act" disabled={props.replace!.oneOff} aria-busy={props.replace!.busy ? "true" : undefined} title={props.replace!.oneTitle} onClick={() => props.replace!.onOne()}>
        {t("deliverables.find.replace")}
      </button>
      <button type="button" class="dlv-btn dlv-mfind-act" disabled={props.replace!.allOff} aria-busy={props.replace!.busy ? "true" : undefined} aria-label={t("deliverables.find.replaceAll")} title={t("deliverables.find.replaceAll")} onClick={() => props.replace!.onAll()}>
        {t("deliverables.library.all")}
      </button>
    </>
  );
  return (
    <>
      <Portal mount={props.barMount}>
        <div class={`dlv-mfind dlv-mfind-top ${props.findClass}`} role="search" aria-label={props.label} data-replace={inBar() ? (unfolded() ? "open" : "folded") : undefined} data-find-skip ref={(el) => props.barRef?.(el)} onKeyDown={(e: KeyboardEvent) => props.onKey(e)}>
          <button type="button" class="dlv-tool is-icon dlv-mfind-btn" aria-label={t("deliverables.bar.closeFind")} title={t("deliverables.bar.closeFind")} onClick={() => props.onClose()}>
            <Ic i="i-x" />
          </button>
          <Show when={inBar()}>
            <button type="button" class="dlv-tool is-icon dlv-mfind-btn dlv-mfind-more" aria-label={t("deliverables.find.showReplace")} title={t("deliverables.find.showReplace")} aria-expanded={unfolded() ? "true" : "false"} onClick={fold}>
              <Ic i="i-chev" />
            </button>
          </Show>
          <label class="dlv-mfind-field">
            <input
              ref={(el) => {
                findField = el;
                props.inputRef(el);
              }}
              class={`dlv-input dlv-mfind-input ${props.inputClass}`}
              type="text"
              dir="auto"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              enterkeyhint="search"
              placeholder={t("deliverables.bar.find")}
              aria-label={t("deliverables.bar.find")}
              value={props.query}
              onInput={(e) => props.onQuery(e.currentTarget.value)}
              onKeyDown={(e) => props.onFindKey(e)}
            />
            <span class={`dlv-readout dlv-mfind-n ${props.countClass}`} role="status" aria-live="polite">
              {props.count}
            </span>
          </label>
          <button type="button" class="dlv-tool is-icon dlv-mfind-btn" aria-label={t("deliverables.bar.previousMatch")} title={t("deliverables.bar.previousMatch")} disabled={!props.canStep} onClick={() => props.onPrev()}>
            <Ic i="i-upc" />
          </button>
          <button type="button" class="dlv-tool is-icon dlv-mfind-btn" aria-label={t("deliverables.bar.nextMatch")} title={t("deliverables.bar.nextMatch")} disabled={!props.canStep} onClick={() => props.onNext()}>
            <Ic i="i-down" />
          </button>
          <Menu>
            <MenuTrigger class="dlv-tool is-icon dlv-mfind-btn dlv-mfind-opts" aria-label={t("deliverables.find.findOptions")} title={t("deliverables.find.findOptions")} data-active={props.optionsSet ? "true" : undefined}>
              <Ic i="i-more" />
            </MenuTrigger>
            <MenuContent class="pop upop dlv-menu dlv-mfind-pop" side="bottom" align="end" sideOffset={4} collisionPadding={8} aria-label={t("deliverables.find.findOptions")}>
              <For each={props.checks}>
                {(c) => (
                  <MenuCheckboxItem class="mi" value={c.id} checked={c.checked} onCheckedChange={(on: boolean) => c.set(on)}>
                    {check()}
                    {c.label}
                  </MenuCheckboxItem>
                )}
              </For>
              <Show when={props.radio}>
                {(r) => (
                  <>
                    <MenuSeparator class="sep" />
                    <MenuRadioGroup value={r().value} onValueChange={(v: string) => r().set(v)} aria-label={r().label}>
                      <For each={r().items}>
                        {(o) => (
                          <MenuRadioItem class="mi" value={o.id} label={o.label}>
                            {check()}
                            {o.label}
                          </MenuRadioItem>
                        )}
                      </For>
                    </MenuRadioGroup>
                  </>
                )}
              </Show>
            </MenuContent>
          </Menu>
          <Show when={inBar()}>
            <div class="dlv-mfind-in" role="group" aria-label={t("deliverables.find.replace")} ref={(el) => (replaceGroup = el)}>
              {replaceParts()}
            </div>
          </Show>
        </div>
      </Portal>
      <Show when={props.replace && props.footMount}>
        {(mount) => (
          <Portal mount={mount()}>
            <div class={`dlv-mfind dlv-mfind-foot ${props.findClass}`} role="group" aria-label={t("deliverables.find.replace")} data-find-skip ref={(el) => props.footRef?.(el)} onKeyDown={(e: KeyboardEvent) => props.onKey(e)}>
              {replaceParts()}
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
