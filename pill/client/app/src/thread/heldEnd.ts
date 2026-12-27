// Whether a thread puts itself at its end as words come in, as its follow has it (`follow.ts`, `follows`): for what is
// drawn inside the pane and must know whether the reader is taken along or stays where they are (`md/Words.tsx`, a
// reply's code cut as it ends). Not while they read further up, nor while they hold a press on it at its very end: what
// is under the pointer stays there. The gap to the end does not say: words just drawn open one before the follow's next
// frame closes it.

const followed = new WeakMap<Element, () => boolean>();

/** A thread's follow says how its pane is held. The latest one said of a pane counts; it goes with the pane. */
export function sayHeldEnd(pane: Element, follows: () => boolean): void {
  followed.set(pane, follows);
}

/** Whether `pane` takes its reader along to its end; undefined for one no follow holds. Reads no layout. */
export const heldEnd = (pane: Element): boolean | undefined => followed.get(pane)?.();
