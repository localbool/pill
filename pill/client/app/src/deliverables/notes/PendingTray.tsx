// The foot's tray bar (DELIVERABLES_UNIFIED_SPEC 7.1, `#19158` 2.4): drawn only while something waits (the member's
// edits not yet returned, drafts, replies), one line of tokens and one send.
//
//   Your edits (rev 4 → 6) · 2 notes, 1 reply …………………… [Send updates to thread]
//
// The drafts themselves are Notes' "Ready to send" section (`NotesOverlay`): this is no panel of its own. Pressing the
// words opens Notes there. The send goes to the file's thread in one wake (edits and notes together); a file no thread
// made has no thread yet, and the button reads Start thread. In an ask there is no send here: its answers carry what
// waits; nor in a notice from no thread, whose Start thread does. A notice a thread posted sends back to it from here.

import { Show, createEffect, createSignal } from "solid-js";
import { trayLine } from "./notesModel";
import { Refused } from "./Refused";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export interface PendingTrayProps {
  /** `updatesSummary`'s tokens: "Your edits (rev 4 → 6) · 2 notes"; nothing is drawn while it is "". */
  summary: string;
  /** "Send updates to thread" (a thread to send to) or "Start thread" (none yet). */
  sendWord?: string;
  /** Sends everything that waits; resolves once the hub took it (then it leaves the tray at once). */
  onSend?: () => Promise<unknown>;
  /** Opens Notes at "Ready to send". */
  onOpen?: () => void;
  /** Nothing can be sent from here (an ask's answers, or a notice from no thread, carry it). */
  readOnly?: boolean;
  /**
   * Why the last send was refused, kept by the host (it outlives the tray, which folds away while a send is drawn as
   * sent): said here in place of the tray's own. Left out, the tray keeps its own.
   */
  error?: string;
  /** Puts the host's refusal away (`error`). */
  onDismissError?: () => void;
}

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PendingTray(props: PendingTrayProps) {
  /**
   * A send on its way, while the tray still says what it took. What it took leaves the tray at once (Wave E2: drawn as
   * sent before the hub answers), so the tray folds away; anything the tray says after that (a new draft, a reply
   * written meanwhile) has a live Send at once: the surface sends one batch at a time, and never one draft twice. A
   * tray that says the same as at the press (unsaved edits kept back) is Sending until the hub answers.
   */
  const [sending, setSending] = createSignal(false, { ownedWrite: true });
  createEffect(
    () => props.summary,
    () => void setSending(false),
    { defer: true },
  );
  const [error, setError] = createSignal("");
  const send = async () => {
    if (sending() || !props.onSend) return;
    setSending(true);
    setError("");
    try {
      await props.onSend();
    } catch (e) {
      setError(words(e));
    } finally {
      setSending(false);
    }
  };
  /** Why the last send did not go: over the tray's one line, never squeezed into it. */
  const why = () => props.error || error();
  let sendBtn: HTMLButtonElement | undefined;
  return (
    <Show when={props.summary}>
      <div class={["dlv-tray-foot", { "is-refused": !!why() }]} role="group" aria-label={t("deliverables.note.readyToSend")}>
        <Show when={why()}>
          {(w) => (
            <Refused
              what={props.sendWord === t("deliverables.startThread") ? t("deliverables.send.threadNotStarted") : t("deliverables.send.updatesNotSent")}
              why={w()}
              onDismiss={(keys) => {
                setError("");
                props.onDismissError?.();
                if (keys) sendBtn?.focus();
              }}
            />
          )}
        </Show>
        <button type="button" class="dlv-tray-summary" onClick={() => props.onOpen?.()}>
          <span role="status">{trayLine(props.summary)}</span>
        </button>
        <Show when={!props.readOnly && props.onSend}>
          {/* Disabled while the tray still says what is on its way: a second press never sends the same drafts twice. */}
          <button
            type="button"
            ref={(el) => (sendBtn = el)}
            class="dlv-btn is-primary"
            disabled={sending()}
            aria-busy={sending() ? "true" : undefined}
            aria-label={sending() ? t("deliverables.send.sending") : (props.sendWord ?? t("deliverables.send.updatesToThread"))}
            onClick={() => void send()}
          >
            {/* "Send updates to thread": " to thread" folds away on a phone (#19158 V1); the button's name keeps it. One
                span round the words: the button's flex gap never opens between "updates" and "to thread". */}
            <Show when={!sending() && (props.sendWord ?? t("deliverables.send.updatesToThread")) === t("deliverables.send.updatesToThread")} fallback={sending() ? t("deliverables.send.sending") : props.sendWord}>
              <span>
                {t("deliverables.note.sendUpdates")}<span class="dlv-send-to">{t("deliverables.note.toThread")}</span>
              </span>
            </Show>
          </button>
        </Show>
      </div>
    </Show>
  );
}
