// A menu of a thread's own: the library's, closed as its thread goes out of sight (`parked.ts`). Hidden with the pane it
// would still be open: the next Escape or press anywhere would be its to take, and it would be up again on the way back.

import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Menu } from "@ui-sdk/solid/menu";
import type { MenuProps } from "@ui-sdk/solid/menu";
import { onPark, useParked } from "./parked";

export function PaneMenu(props: Pick<MenuProps, "onAction" | "presentation" | "children">): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  onPark(useParked(), () => setOpen(false));
  return (
    <Menu open={open()} onOpenChange={(o: boolean) => setOpen(o)} onAction={props.onAction} presentation={props.presentation}>
      {props.children}
    </Menu>
  );
}
