// New project's sheet, open or not, for the controls that open it (the rail's +, Settings, the setup guide), and the
// project just made until the rail shows it. The sheet itself is `NewProject.tsx`, fetched after the first screen.

import { createSignal, untrack } from "solid-js";

const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
export { isOpen, setOpen };

/** Makes the sheet's draft anew: the sheet's own, given once it is here. */
let fresh: (() => void) | null = null;
export function onNewProject(make: () => void): void {
  fresh = make;
  if (untrack(isOpen)) make();
}

/** Opens New project over wherever the member is. */
export function openNewProject(): void {
  if (untrack(isOpen)) return;
  fresh?.();
  setOpen(true);
}

/** A project just made here, until the rail has brought its button into view. */
const [arriving, setArriving] = createSignal<string | null>(null, { ownedWrite: true });
export { arriving, setArriving };
/** The rail has brought `project`'s button into view. */
export function arrived(project: string): void {
  if (untrack(arriving) === project) setArriving(null);
}
