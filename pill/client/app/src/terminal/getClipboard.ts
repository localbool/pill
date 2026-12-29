// Get clipboard: another machine's clipboard onto this device's, because the member pressed for it (never because of
// anything a terminal printed: `clipboard.ts`). One at a time; what was on it is never drawn, said or logged (it may be a
// password), only how much, and is kept no longer than the toast that can paste it. Pure of the page: what it asks and
// what it says are passed in.

import { copyText, copyWhenReady } from "../clipboard";
import { sizeWords } from "../files/progress";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/terminal";
import { TOAST_ACTION_MS } from "../kit/say";
import type { ToastAction, ToastOptions } from "../kit/toastModel";
import { CLIPBOARD_EMPTY, CLIPBOARD_TOO_LARGE, CLIPBOARD_UNAVAILABLE, both, reasonOf, wordOf } from "./reasons";

/** The one toast of it. */
export const CLIPBOARD_TOAST = "terminal-clipboard";
/** Nothing is drawn of an ask answered sooner. */
export const ASKING_MS = 150;

/** How much was copied, never what: `14 lines · 1.2 KB`. */
export function amountWords(text: string): string {
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/).length;
  const size = sizeWords(new TextEncoder().encode(text).length);
  return lines === 1 ? t("terminal.screen.amountOne", { size }) : t("terminal.screen.amountMany", { n: lines, size });
}

/** The terminal it was asked from. */
export interface AskedFrom {
  key: string;
  /** Still open, on screen, and the one the keyboard is in. */
  here(): boolean;
  paste(text: string): void;
}

export interface GetClipboardOptions {
  read(node: string): Promise<string>;
  name(node: string): string;
  /** `pastesInto`: the terminal its Paste goes into (`AskedFrom.key`), "" where it offers none: taken down as that one is left. */
  toast(o: ToastOptions, pastesInto: string): void;
  /** A refusal that is not the clipboard's own (no answer, remote commands off, an old node): said as any of them is. */
  refused(node: string, reason: string): void;
  /** Being asked for, long enough to say so. */
  asking(on: boolean): void;
  /** This machine has none to read. */
  unavailable(node: string): void;
  copy?: typeof copyText;
  copyWhenReady?: typeof copyWhenReady;
}

export function createGetClipboard(on: GetClipboardOptions) {
  const copy = on.copy ?? copyText;
  const whenReady = on.copyWhenReady ?? copyWhenReady;
  let busy = false;
  const said = (text: string, subtitle: string, more: Partial<ToastOptions>, pastesInto = "") =>
    on.toast({ id: CLIPBOARD_TOAST, text, subtitle, heard: [text, ...subtitle.split(" \u00b7 ")].reduce(both), ...more }, pastesInto);

  return {
    /** Asks `node`, in the press this runs in, for the terminal `from`: the one Paste pastes into, and no other. */
    async get(node: string, from: AskedFrom): Promise<void> {
      if (busy) return;
      busy = true;
      const slow = setTimeout(() => on.asking(true), ASKING_MS);
      try {
        const reading = on.read(node);
        // The write is asked for now, before anything is waited for.
        const copied = await whenReady(reading);
        const text = await reading;
        const amount = amountWords(text);
        // Looked at as it is offered and again as it is pressed: a line of it pasted elsewhere would run there.
        const pasteIt = { label: t("terminal.screen.paste"), run: () => void (from.here() && from.paste(text)) };
        const offer = (title: string, more: Partial<ToastOptions>, first: ToastAction[] = []) => {
          const pastes = from.here();
          const actions = [...first, ...(pastes ? [pasteIt] : [])];
          said(title, amount, { ...more, ...(actions.length ? { actions } : {}) }, pastes ? from.key : "");
        };
        const done = () => offer(t("terminal.screen.copiedFrom", { name: on.name(node) }), { icon: "i-copy" });
        if (copied) return done();
        // As sensitive as the first write was: it is the same words.
        const again = () => void copy(text, false, true).then((ok) => (ok ? done() : offer(t("terminal.reason.clipboardBlocked"), { tone: "fault" })));
        offer(t("terminal.screen.from", { name: on.name(node) }), { icon: "i-copy" }, [{ label: t("terminal.screen.copy"), primary: true, keepOpen: true, run: again }]);
      } catch (err) {
        const reason = reasonOf(err);
        if (reason.includes(CLIPBOARD_UNAVAILABLE)) on.unavailable(node);
        if (![CLIPBOARD_EMPTY, CLIPBOARD_UNAVAILABLE, CLIPBOARD_TOO_LARGE].some((r) => reason.includes(r))) return on.refused(node, reason);
        // None there to read: its button goes with this, so it stays long enough to say why.
        said(on.name(node), wordOf(reason, reason), reason.includes(CLIPBOARD_EMPTY) ? {} : { tone: "fault", ...(reason.includes(CLIPBOARD_UNAVAILABLE) ? { duration: TOAST_ACTION_MS } : {}) });
      } finally {
        clearTimeout(slow);
        on.asking(false);
        busy = false;
      }
    },
  };
}
