// The sealed secret field (Secret ask, "The field"; Open point 15: the one field for a secret, for the secret ask, the
// channel wizard and Settings). A covered `textarea`, never a password field and never inside a form, so a key of
// several lines keeps its line breaks and no browser or password manager offers to fill it or to save it. Paste first;
// Show, Hide and Clear as words in the box; a count that says how much arrived without showing it.
//
// The value lives in the field and nowhere else: never in a signal, a name, an announcement, storage or the address. It
// is emptied when the field is taken down, and whenever its owner clears it (after a send was taken). Covered again
// when the page is hidden, and whenever its owner asks (`cover()`: a mode change, before a send).
//
// On a panel (a card, a sheet, Settings' groups), the field's surface is `--u-step`, which a panel must set to its own
// step so the field shows on it: `--u-step: var(--u-control)` on the panel or a wrapper (the kit's `.u-on-panel` does
// it; the secret ask's thread card sets it on `.um-secret-inl`). On the ground, the kit's default holds.

import { Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { MAX_SECRET_BYTES, cleanSecretValue, countSecret, exactSecretValue, measureSecret, normalizeBreaks, secretBytes, tooBigLine, TOO_BIG_ENGLISH } from "./sealedSecret";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";

export { MAX_SECRET_BYTES, cleanSecretValue, countSecret, tooBigLine } from "./sealedSecret";

/** What the field's owner may do to it. Every method reads or writes the field itself. */
export interface SealedSecretFieldHandle {
  /** The value as it would be sent: cleaned (`cleanSecretValue`), or as typed with `preserveWhitespace`. */
  read(): string;
  /** Empties it, covers it, and with `focus` puts the focus in it. */
  clear(focus?: boolean): void;
  focus(): void;
  /** Covers it again if it was shown. */
  cover(): void;
  /**
   * Words moved in from somewhere else (a guard's "Move it to the secret field"): all of them, cleaned as a paste is,
   * covered, counted, focused and said aloud. More than the field holds is not moved: false, and `onOverLimit`.
   */
  setValueFromMove(raw: string): boolean;
}

export interface SealedSecretFieldProps {
  /** What the value is of: the field's hidden label reads "Value of NAME". */
  name: string;
  /** Its placeholder ("Paste the value"); never covered. */
  placeholder?: string;
  /** Read-only, as while an answer is on its way: the value stays, covered. */
  readOnly?: boolean;
  /** Busy: Paste, Show and Clear are off, the field read-only. */
  busy?: boolean;
  /**
   * The value counts to the letter (a password): the spaces at its ends are kept, typed or pasted, and only line breaks
   * go (`exactSecretValue`). Left out, a value of one line loses them, since a key copied with a space never means it.
   */
  preserveWhitespace?: boolean;
  /** The most bytes it takes; left out, 64 KiB. */
  maxBytes?: number;
  /** A line under the box from its owner, in place of the field's own (what could not be pasted). */
  statusError?: string;
  /** How much the value holds, cleaned, each time it changes: never the value. */
  onMetaChange?: (meta: { empty: boolean; bytes: number; lines: number; chars: number }) => void;
  /** A paste (or a move) that would be more than it takes was refused: what to say (from `maxBytes`). Left out, the
   *  field says it on its own line under the box. */
  onOverLimit?: (msg: string) => void;
  /** Given the handle once the field is drawn. */
  handleRef?: (h: SealedSecretFieldHandle) => void;
  /** The ids prefix; left out, one of its own. */
  id?: string;
  /** Where Paste could not read the clipboard: how to paste instead (the owner's words for the platform). */
  denied?: () => string;
}

/** Said when a paste or a move would be more than the field takes, at the default limit (64 KiB), in English: `tooBigLine` says it in the language spoken. */
export const SECRET_TOO_BIG = TOO_BIG_ENGLISH;

let drawn = 0;

export function SealedSecretField(props: SealedSecretFieldProps): JSX.Element {
  const id = props.id ?? `ssf-${++drawn}`;
  const max = () => props.maxBytes ?? MAX_SECRET_BYTES;
  const clean = (raw: unknown): string => (props.preserveWhitespace ? exactSecretValue(raw) : cleanSecretValue(raw));
  let ta: HTMLTextAreaElement | undefined;
  let gone = false;
  // What is drawn about the value, never the value: whether it holds one, its shape, its count.
  const [has, setHas] = createSignal(false, { ownedWrite: true });
  const [many, setMany] = createSignal(false, { ownedWrite: true });
  const [shown, setShownSig] = createSignal(false, { ownedWrite: true });
  const [count, setCount] = createSignal("", { ownedWrite: true });
  const [tell, setTell] = createSignal("", { ownedWrite: true });
  const [live, setLive] = createSignal("", { ownedWrite: true });
  // Kept beside the signal: a signal's new value is read only once the update has run.
  let shownNow = false;

  const say = (text: string) => {
    setLive("");
    requestAnimationFrame(() => !gone && setLive(text));
  };
  const off = () => !!props.busy || !!props.readOnly;
  /** More than the field takes: its owner says so, else the field's own line under the box does. */
  const overLimit = () => {
    const msg = tooBigLine(max());
    if (props.onOverLimit) props.onOverLimit(msg);
    else setTell(msg);
  };

  /** Shown, a value folds onto as many lines as it needs, and the field grows to hold them (by its rows, eight at most). */
  const fit = () => {
    if (!ta) return;
    const lines = ta.value.split("\n").length;
    ta.rows = Math.min(8, Math.max(1, lines));
    // Shown, the value wraps at the field's edge (a key's long lines too): the field grows to hold the wrapped lines.
    if (shownNow && ta.scrollHeight > ta.clientHeight + 1) {
      const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
      ta.rows = Math.min(8, Math.max(1, Math.ceil((ta.scrollHeight - (ta.offsetHeight - ta.clientHeight)) / lh)));
    }
  };
  const sync = () => {
    if (!ta) return;
    const v = ta.value;
    const kept = clean(v);
    setHas(v.length > 0);
    setMany(v.split("\n").length > 1);
    setCount(countSecret(kept));
    if (v.length) setTell("");
    fit();
    props.onMetaChange?.(measureSecret(kept));
  };
  const setShown = (on: boolean, tellIt = true) => {
    shownNow = on;
    setShownSig(on);
    requestAnimationFrame(() => !gone && fit());
    if (tellIt) say(on ? t("panels.kit.secret.shown") : t("panels.kit.secret.hidden"));
  };
  /** What was pasted goes in the same way from the keys and from the Paste button: at the caret, over what is selected. */
  const take = (raw: string) => {
    if (!ta || off()) return;
    let text = props.preserveWhitespace ? clean(raw) : normalizeBreaks(raw);
    if (!props.preserveWhitespace && !/\n/.test(text.trim())) text = text.trim();
    if (!text) {
      setTell(t("panels.kit.secret.noText"));
      ta.focus();
      return;
    }
    ta.focus();
    const from = ta.selectionStart ?? ta.value.length;
    const to = ta.selectionEnd ?? from;
    const next = ta.value.slice(0, from) + text + ta.value.slice(to);
    if (secretBytes(next) > max()) return void overLimit();
    let ok = false;
    try {
      // Through the editor, so the keys can undo it.
      ok = document.execCommand("insertText", false, text);
    } catch {
      ok = false;
    }
    if (!ok || ta.value !== next) {
      ta.value = next;
      ta.setSelectionRange(from + text.length, from + text.length);
    }
    sync();
    say(t("panels.kit.secret.pasted", { size: countSecret(clean(ta.value)) }));
  };
  const pasteBtn = async () => {
    let text: string;
    try {
      if (!navigator.clipboard?.readText) throw new Error("no clipboard");
      text = await navigator.clipboard.readText();
    } catch {
      if (gone) return;
      setTell(props.denied?.() ?? t("panels.kit.secret.denied"));
      ta?.focus();
      return;
    }
    if (!gone) take(text);
  };
  const clear = (focus = true) => {
    if (!ta) return;
    ta.value = "";
    setShown(false, false);
    setTell("");
    sync();
    if (focus) {
      ta.focus();
      say(t("panels.kit.secret.cleared"));
    }
  };
  // Away from the page, the value is covered again.
  const away = () => {
    if (document.hidden && shownNow) setShown(false, false);
  };
  document.addEventListener("visibilitychange", away);
  onCleanup(() => {
    gone = true;
    document.removeEventListener("visibilitychange", away);
    if (ta) ta.value = "";
  });

  const handle: SealedSecretFieldHandle = {
    read: () => clean(ta?.value ?? ""),
    clear: (focus = false) => clear(focus),
    focus: () => ta?.focus(),
    cover: () => shownNow && setShown(false, false),
    setValueFromMove(raw: string) {
      if (!ta || gone) return false;
      const value = clean(raw);
      setShown(false, false);
      if (secretBytes(value) > max()) {
        ta.value = "";
        sync();
        overLimit();
        return false;
      }
      ta.value = value;
      sync();
      ta.focus();
      say(t("panels.kit.secret.moved"));
      return true;
    },
  };

  const block = (e: Event) => {
    if (!shownNow) e.preventDefault();
  };

  return (
    <div class="um-secret-new">
      <div
        class="um-secret-box"
        data-lines={many() ? "n" : "1"}
        data-shown={shown() ? "" : undefined}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            ta?.focus();
          }
        }}
      >
        <label class="um-secret-f">
          <span class="u-sr">{t("panels.kit.secret.valueOf", { name: props.name })}</span>
          <textarea
            ref={(el) => {
              ta = el;
              el.value = "";
              // Set as an attribute: Solid leaves a `false` boolean out, and a spell checker would then read the value.
              el.setAttribute("spellcheck", "false");
              el.addEventListener("paste", (e) => {
                const raw = e.clipboardData?.getData("text/plain");
                if (raw == null) return;
                e.preventDefault();
                take(raw);
              });
              for (const ev of ["copy", "cut", "dragstart"]) el.addEventListener(ev, block);
              queueMicrotask(() => {
                sync();
                props.handleRef?.(handle);
              });
            }}
            id={`${id}-in`}
            class="u-input mono um-secret-in"
            rows={1}
            wrap="off"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            data-1p-ignore=""
            data-lpignore="true"
            data-bwignore=""
            data-form-type="other"
            placeholder={props.placeholder ?? t("panels.kit.secret.placeholder")}
            readonly={off()}
            aria-describedby={`${id}-sr ${id}-n`}
            onInput={() => sync()}
          />
        </label>
        <div class="um-secret-btns">
          <Show
            when={has()}
            fallback={
              <button type="button" class="um-secret-b" disabled={off()} onClick={() => void pasteBtn()}>
                {t("panels.kit.secret.paste")}
              </button>
            }
          >
            <button type="button" class="um-secret-b" aria-label={shown() ? t("panels.kit.secret.hide") : t("panels.kit.secret.show")} disabled={off()} onClick={() => setShown(!shownNow)}>
              {shown() ? t("common.hide") : t("common.show")}
            </button>
            <button type="button" class="um-secret-b" disabled={off()} onClick={() => clear(true)}>
              {t("common.clear")}
            </button>
          </Show>
        </div>
      </div>
      <p class="u-sr" id={`${id}-sr`}>
        {t("panels.kit.secret.covered")}
      </p>
      <p class="um-secret-n" id={`${id}-n`} hidden={!count()}>
        {count()}
      </p>
      <p class="um-secret-tell" data-state={props.statusError ? "error" : undefined} role="status" hidden={!(props.statusError || tell())}>
        {props.statusError || tell()}
      </p>
      <p class="u-sr" role="status">
        {live()}
      </p>
    </div>
  );
}
