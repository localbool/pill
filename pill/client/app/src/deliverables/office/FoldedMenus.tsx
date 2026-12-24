// The Office suite's Menus button: where a menu bar folds into the strip (a surface 1,024px wide or less, or any finger),
// its menus drill in place, one column at a time with a way back, never a submenu hung past the screen's edge. Sheets,
// Docs and Slides each draw their own lines (their own classes, the column for a tick Sheets keeps, Slides' word span);
// this holds what the three do alike: the list of menus, drilling in and back out, the keys handed to the column's first
// line, and the list again once it closes. Each button finds only its own column (another file may be open on the page).

import { For, Show, createSignal } from "solid-js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/solid/menu";
import type { JSX } from "@solidjs/web";

/** One menu of a bar, as the Menus button lists it. */
export type FoldedMenu = { readonly id: string; readonly label: string };

/** A line the Menus button draws itself: the list's lines and the way back are its own; the editor runs every other. */
export const isFoldedLine = (value: string): boolean => value.startsWith("menu:") || value === "menu-back";

export function FoldedMenus<T extends FoldedMenu>(props: {
  /** The bar's menus in its order. */
  menus: readonly T[];
  /** The button's name, and the open list's (a drilled column is named by its menu). */
  label: string;
  triggerClass: string;
  glyph: JSX.Element;
  contentClass: string;
  side?: "top" | "bottom";
  /** A menu's line in the list, and its class. */
  rowClass: string;
  row: (menu: T) => JSX.Element;
  /** The way back at the head of a drilled column, and its class. */
  backClass: string;
  back: (menu: T) => JSX.Element;
  /** A drilled column's own lines, under the way back. */
  body: (menu: T) => JSX.Element;
  /** A line's value pressed: never one of the button's own. */
  onAction?: (value: string) => void;
  onCheckedChange?: (on: boolean, detail: { value: string }) => void;
}): JSX.Element {
  const [drill, setDrill] = createSignal<string | null>(null, { ownedWrite: true });
  const mark = `m${Math.random().toString(36).slice(2, 10)}`;
  const open = () => props.menus.find((m) => m.id === drill());
  /** Drills in (or back out, with null) and hands the keys to the column's first line that does anything. */
  const openDrill = (id: string | null) => {
    setDrill(id);
    queueMicrotask(() => (document.querySelector(`[data-drill="${mark}"]`)?.querySelector(".mi:not([data-disabled],[aria-disabled=true])") as HTMLElement | null)?.focus());
  };
  return (
    <Menu
      onAction={(value: string) => {
        if (!isFoldedLine(value)) props.onAction?.(value);
      }}
      onCheckedChange={(on: boolean, detail: { value: string }) => props.onCheckedChange?.(on, detail)}
      onOpenChange={(o: boolean) => {
        if (!o) setDrill(null);
      }}
    >
      <MenuTrigger class={props.triggerClass} aria-label={props.label} title={props.label}>
        {props.glyph}
      </MenuTrigger>
      <MenuContent class={props.contentClass} data-drill={mark} side={props.side ?? "bottom"} align="start" sideOffset={4} collisionPadding={8} aria-label={open()?.label ?? props.label}>
        <Show
          when={open()}
          fallback={
            <For each={props.menus}>
              {(m) => (
                <MenuItem class={props.rowClass} value={`menu:${m.id}`} closeOnSelect={false} onSelect={() => openDrill(m.id)}>
                  {props.row(m)}
                </MenuItem>
              )}
            </For>
          }
        >
          {(m) => (
            <>
              <MenuItem class={props.backClass} value="menu-back" closeOnSelect={false} onSelect={() => openDrill(null)}>
                {props.back(m())}
              </MenuItem>
              {props.body(m())}
            </>
          )}
        </Show>
      </MenuContent>
    </Menu>
  );
}
