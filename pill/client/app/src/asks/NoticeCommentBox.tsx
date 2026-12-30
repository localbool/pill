// A comment on a notice as a whole, sent back to the thread that posted it (waves/active #25900, Part D): Comment opens
// one field under the notice's words or file, Send posts it to that thread in one message, Cancel or Escape folds it.
// For a notice with words only (`NoticeDetailSheet`) and one that delivers a file (`NoticeView`) alike; a notice from no
// thread has no Comment. It is never a note on the file: the file's own drafts and edits go by its tray, untouched here.
// The notice stays in the Inbox after a send. Send never waits for the hub: the message is drawn in the thread at once
// (`predict.ts`, `thread.send`), the field folds and "Sent to thread" shows in the same press. Not taken while the same
// notice is still open there and nothing new was typed, the field opens again with the words as typed and says why;
// otherwise (another notice open, the notice left, new words typed) the words are kept for that notice, its Comment
// opens with them, and a toast says so with Open thread. Refused words are never lost, nor put in another notice's box.

import { Show, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isImeComposing } from "../kit/ime";
import { sendToThread } from "../deliverables/hubBridge";
import { toast } from "../kit/Toast";
import { go } from "../route";
import { the } from "../sync";
import { Ic } from "../ui";
import { formatNoticeComment } from "./noticeComment";
import { VoiceButton } from "../dictation/VoiceButton";
import { insertAt } from "../dictation/record";
import { signedIf } from "../dictation/signature";
import { VoiceBar, VoiceNotice, useVoiceHost } from "../dictation/voiceHost";
import "./notice-sheet.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export { formatNoticeComment };

/** One notice's comment, shared by the Comment button and its field wherever the notice draws them. */
export interface NoticeComment {
  open: () => boolean;
  setOpen: (on: boolean) => void;
  draft: () => string;
  setDraft: (text: string) => void;
  /** Whether the mic put words in the draft: sent signed as dictated (`dictation/signature.ts`). */
  dictated: () => boolean;
  setDictated: (on: boolean) => void;
  /** The Comment button, to give the focus back to. */
  trigger: { el: HTMLButtonElement | null };
  /**
   * Why the last comment was not sent, said under the field: kept here, beside the words, since the field folds as it
   * is sent and opens again, drawn afresh, if the hub refuses it.
   */
  error: () => string;
  setError: (why: string) => void;
  /** Which notice the state is on now: bumped as another notice takes it (`reset`). */
  epoch: () => number;
  /** Another notice takes the state: its field folded and emptied, and nothing said under it. */
  reset: () => void;
  /** Gone with the screen that made it (a notice's own view, left). */
  alive: () => boolean;
}

export function createNoticeComment(): NoticeComment {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [draft, setDraft] = createSignal("", { ownedWrite: true });
  const [dictated, setDictated] = createSignal(false, { ownedWrite: true });
  const [error, setError] = createSignal("", { ownedWrite: true });
  let epoch = 0;
  let alive = true;
  onCleanup(() => (alive = false));
  return {
    open,
    setOpen: (on) => void setOpen(on),
    draft,
    // Emptied (sent, another notice taking the state, every word typed away), it is no longer spoken.
    setDraft: (t) => {
      setDraft(t);
      if (!t.trim()) setDictated(false);
    },
    dictated,
    setDictated: (on) => void setDictated(on),
    trigger: { el: null },
    error,
    setError: (w) => void setError(w),
    epoch: () => epoch,
    reset: () => {
      epoch++;
      setOpen(false);
      setDraft("");
      setDictated(false);
      setError("");
    },
    alive: () => alive,
  };
}

/** Words of a comment the hub refused once their field could not take them back, by notice: its next Comment has them. */
const unsent = new Map<string, { words: string; why: string; spoken: boolean }>();
/** Bumped as words are kept: a reply line already there, which nothing opens, takes them at once. */
const [keptAt, setKeptAt] = createSignal(0, { ownedWrite: true });

/** Comment: opens the field. Hidden while the field is open; the field has its own Cancel and Send. */
export function CommentButton(props: { comment: NoticeComment; class?: string }): JSX.Element {
  return (
    <Show when={!props.comment.open()}>
      <button type="button" class={props.class ?? "btn"} aria-expanded="false" ref={(el) => (props.comment.trigger.el = el)} onClick={() => {
          // Opened afresh: nothing said under it from before (words refused for this notice come back in the field).
          props.comment.setError("");
          props.comment.setOpen(true);
        }}>
        {t("asks.comment")}
      </button>
    </Show>
  );
}

/** The field: the words, then Cancel and Send. ⌘/Ctrl+Enter sends; Escape folds it and nothing else. */
export function NoticeCommentBox(props: {
  comment: NoticeComment;
  thread: string;
  title: string;
  /** The notice commented on: its refused words are kept for it. Left out, the thread and title stand for it. */
  notice?: string;
  deliverableName?: string | null;
  /** How it is sent; left out, to the thread as a message (`thread.send`). */
  send?: (thread: string, text: string) => Promise<void>;
  /** The buttons' class, as the buttons around it: `btn` (Notice Focus) or the kit's `u-btn` (the sheet). */
  btn?: "btn" | "u-btn";
  /**
   * Always there, one line in the notice's foot: to whom it goes is its own words (`to`), it grows as it is written in, and
   * Send shows once there is something to send. Nothing opens it and nothing folds it.
   */
  line?: boolean;
  /** Who it goes to, by name: the thread that posted the notice. */
  to?: string;
}): JSX.Element {
  const b = () => props.btn ?? "btn";
  const c = props.comment;
  const line = untrack(() => !!props.line);
  const error = c.error;
  const setError = c.setError;
  // Spoken, the bar takes the field and its buttons' place: the field stays, hidden, with what was typed.
  const voice = useVoiceHost();
  let field: HTMLTextAreaElement | undefined;
  const fold = () => {
    if (line) {
      c.setOpen(false);
      setError("");
      return field?.blur();
    }
    c.setOpen(false);
    setError("");
    // The button is drawn again once the field folds: the focus goes back to it then.
    queueMicrotask(() => c.trigger.el?.focus());
  };
  const keyOf = () => props.notice || `${props.thread}\u0001${props.title}`;
  // Words this notice's comment had refused while its field was away: back in the field, with why.
  const takeKept = () => {
    const kept = unsent.get(keyOf());
    if (!kept) return;
    if (c.draft().trim()) return; // Something new is being written: the kept words wait for the next empty field.
    unsent.delete(keyOf());
    c.setDraft(kept.words);
    c.setDictated(kept.spoken);
    setError(kept.why);
  };
  // This field still drawn: a file opened over the notice puts its foot away, the notice itself still there.
  let here = true;
  onCleanup(() => void (here = false));
  if (!line) untrack(takeKept);
  else {
    // Once what drew it has settled: a sheet that goes on to another notice empties the state as this line is made
    // (`reset`), and words given back before that would go with it.
    createEffect(
      () => [keptAt(), !c.draft().trim()] as const,
      () => queueMicrotask(() => here && untrack(takeKept)),
    );
    // Spoken into, it is being written, words in it yet or not: what waits on a comment (the sheet going on to a file
    // pinned meanwhile) waits on this too.
    createEffect(
      () => voice.on(),
      (on) => c.setOpen(on),
      { defer: true },
    );
    onCleanup(() => voice.on() && c.setOpen(false));
  }
  const submit = () => {
    const typed = c.draft();
    const words = typed.trim();
    // While the mic records or writes down, its bar has the keys (Done): nothing is sent from under it.
    if (!words || voice.on()) return;
    // Spoken words go signed, the signature the message's last paragraph (after the member's words); kept with them if
    // the hub refuses, so words given back are still the spoken ones.
    const spoken = c.dictated();
    setError("");
    // Who it was for, as it is sent: a refusal comes back to this notice only.
    const key = keyOf();
    const thread = props.thread;
    const epoch = c.epoch();
    let sent: Promise<void>;
    try {
      sent = (props.send ?? sendToThread)(thread, signedIf(formatNoticeComment({ title: props.title, deliverableName: props.deliverableName, comment: words }), spoken));
    } catch (e) {
      sent = Promise.reject(e);
    }
    // Sent: the field folds and says so now, never once the hub has answered.
    c.setDraft("");
    fold();
    toast(t("asks.not.sentThread"));
    sent.catch((e: unknown) => {
      const why = e instanceof Error && e.message ? e.message : t("asks.notSent");
      // The same notice still there, nothing new typed: the words come back in its field, to send again.
      if (c.alive() && c.epoch() === epoch && !c.draft().trim()) {
        c.setDraft(typed);
        c.setDictated(spoken);
        // The line is there already, open only while it is spoken into; gone from view, Comment stands in its place, and
        // opens with the words and why.
        if (!line || !here) c.setOpen(true);
        setError(why);
        toast({ text: t("asks.not.commentNot"), tone: "fault" });
        return;
      }
      // Anywhere else: kept for that notice (its Comment opens with them), and said, with the way to its thread.
      unsent.set(key, { words: typed, why, spoken });
      setKeptAt((n) => n + 1);
      const project = (() => {
        try {
          return String(the().row("thread", thread)?.project ?? "") || null;
        } catch {
          return null;
        }
      })();
      toast({ text: t("asks.not.commentNot"), subtitle: why, tone: "fault", actions: [{ label: t("asks.w.openThread"), run: () => go({ project, screen: { kind: "thread", id: thread } }, { under: null }) }] });
    });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
      e.preventDefault();
      submit();
    }
  };
  // Escape inside the field folds it and nothing else: taken on the window before any listener of the page's (the
  // sheet's close, Notice Focus's way back), which never hear it.
  let box: HTMLDivElement | undefined;
  if (typeof window !== "undefined") {
    const onEscape = (e: KeyboardEvent) => {
      // While the mic records or writes down, Escape is the recording's (dropped, the words kept); the next one folds.
      if (e.key !== "Escape" || isImeComposing(e) || voice.on() || !box || !(document.activeElement instanceof Node) || !box.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      fold();
    };
    window.addEventListener("keydown", onEscape, true);
    onCleanup(() => window.removeEventListener("keydown", onEscape, true));
  }
  const replies = () => (props.to ? t("asks.replyTo", { who: props.to }) : t("asks.reply"));
  const mic = () => (
    <VoiceButton
      id={voice.mic}
      quiet
      class="ib nc-mic"
      onText={(w) => {
        if (!field) return;
        c.setDraft(insertAt(field, w));
        c.setDictated(true);
        field.focus({ preventScroll: true });
      }}
      thread={props.thread}
      scoped
    />
  );
  if (line)
    return (
      <div class={{ "nc-line": true, "nc-box": true, "vcb-rec": voice.on() }} data-voice-phase={voice.on() ? voice.phase() : undefined} data-written={c.draft().trim() ? "" : undefined} role="group" aria-label={t("asks.reply")} ref={(el) => (box = el)}>
        <div class="nc-row nc-l">
          <span class="nc-f">
            <textarea
              class="nc-lt"
              aria-label={replies()}
              placeholder={replies()}
              rows={1}
              value={c.draft()}
              ref={(el) => (field = el)}
              onInput={(e) => {
                c.setDraft(e.currentTarget.value);
                voice.clearNotice();
              }}
              onKeyDown={onKey}
            />
            <span class="nc-ph" aria-hidden="true">
              {replies()}
            </span>
          </span>
          {mic()}
          <Show when={c.draft().trim()}>
            <button type="button" class="ib nc-go" aria-label={t("asks.w.send")} title={t("asks.w.send")} onClick={() => submit()}>
              <Ic i="i-up" class="ic s" />
            </button>
          </Show>
        </div>
        <Show when={error()}>
          <span class="nc-error" role="alert">
            {error()}
          </span>
        </Show>
        <VoiceBar host={voice} field={() => field} />
        <VoiceNotice host={voice} />
      </div>
    );
  return (
    <div class={{ "nc-box": true, "vcb-rec": voice.on() }} data-voice-phase={voice.on() ? voice.phase() : undefined} role="group" aria-label={t("asks.comment")} ref={(el) => (box = el)}>
      <textarea
        class="u-input nc-input"
        aria-label={t("asks.comment")}
        placeholder={t("asks.not.addComment")}
        rows={3}
        value={c.draft()}
        ref={(el) => ((field = el), queueMicrotask(() => el.focus({ preventScroll: true })))}
        onInput={(e) => {
          c.setDraft(e.currentTarget.value);
          voice.clearNotice();
        }}
        onKeyDown={onKey}
      />
      <div class="nc-row">
        <Show when={error()}>
          <span class="nc-error" role="alert">
            {error()}
          </span>
        </Show>
        {mic()}
        <span class="nc-acts">
          <button type="button" class={b()} onClick={fold}>
            {t("asks.w.cancel")}
          </button>
          <button type="button" class={`${b()} pri`} disabled={!c.draft().trim()} onClick={() => submit()}>
            {t("asks.w.send")}
          </button>
        </span>
      </div>
      <VoiceBar host={voice} field={() => field} />
      <VoiceNotice host={voice} />
    </div>
  );
}
