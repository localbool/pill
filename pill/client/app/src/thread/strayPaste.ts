// Files pasted outside every field (the thread, the composer's buttons, the page itself): into a composer on screen.

import { pastedFiles, strayPaste } from "../attach/pastedFiles";
import { captureGhostFilePaste, settledFiles } from "../attach/webkitImagePaste";

/** A composer on screen that takes files pasted outside every field. */
export interface PasteTaker {
  /** Its box, to tell whether it is on screen. */
  box: () => HTMLElement | undefined;
  /** Whether it takes files now (not while a queued message is edited). */
  ready: () => boolean;
  take: (files: File[]) => void;
  /** Files still being made (a pasted picture decoding), each a loading chip now; left out, `take` once they are made. */
  takePending?: (files: Promise<File | null>[]) => void;
}

/** The composers on screen, the newest last, and the one the member last used. */
const takers: PasteTaker[] = [];
let lastUsed: PasteTaker | null = null;

const shown = (t: PasteTaker) => {
  const b = t.box();
  return !!b?.isConnected && b.getClientRects().length > 0;
};

/** The composer a stray paste goes to: the one last used, else the newest one shown; one that takes files now. */
export function pasteTaker(): PasteTaker | undefined {
  const can = (t: PasteTaker) => shown(t) && t.ready();
  return lastUsed && takers.includes(lastUsed) && can(lastUsed) ? lastUsed : [...takers].reverse().find(can);
}

/**
 * A paste outside every field, editable area, window and menu: its files into the composer (`pasteTaker`). Anything
 * else is left to whatever it landed on, and the composer's own words take theirs first (`RichEditor`).
 */
function onPaste(e: ClipboardEvent): void {
  if (e.defaultPrevented || !strayPaste(e.target)) return;
  const to = pasteTaker();
  if (!to) return;
  const files = pastedFiles(e.clipboardData);
  // WebKit's HDR screenshot, a paste of no file: read through the trap, into the composer if it still takes files.
  if (!files.length) {
    captureGhostFilePaste(e, (works) => {
      if (!shown(to) || !to.ready()) return;
      if (to.takePending) return to.takePending(works);
      void settledFiles(works).then((recovered) => {
        if (recovered.length && shown(to) && to.ready()) to.take(recovered);
      });
    });
    return;
  }
  e.preventDefault();
  to.take(files);
}

/** Asked before a paste outside a field: said yes to, so a menu bar's Paste (WebKit's Edit menu) is not greyed out. */
function onBeforePaste(e: Event): void {
  if (strayPaste(e.target) && pasteTaker()) e.preventDefault();
}

/** The composer the member last used (a click, the focus in it). */
export function usedLast(t: PasteTaker): void {
  lastUsed = t;
}

/** Takes stray pastes into `t` while it is mounted: the returned function lets go. */
export function takeStrayPastes(t: PasteTaker): () => void {
  if (!takers.length) {
    document.addEventListener("paste", onPaste);
    document.addEventListener("beforepaste", onBeforePaste);
  }
  takers.push(t);
  return () => {
    const i = takers.indexOf(t);
    if (i >= 0) takers.splice(i, 1);
    if (lastUsed === t) lastUsed = null;
    if (!takers.length) {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("beforepaste", onBeforePaste);
    }
  };
}
