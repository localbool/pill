// A draft to send, as the member edits it: what he writes is what Send approves. The words
// are his until he sends, kept here by ask and part, so the card, Needs you and the ask's
// own screen all show the same edit. A draft can go as several messages: each is its own field,
// split at the caret, moved, or merged back into the one before.

import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { isImeComposing } from "../kit/ime";
import { Words as MdWords } from "../md/Words";
import { send } from "../sync";
import { withOnce } from "./ShownOnce";
import { answering } from "./askRow";
import { Ic, str } from "../ui";
import { heldNow, heldOf, hold, refusedAsRewritten } from "./held";
import { NOTE_UPLOADING, noteCarried, noteGoing, noteSaid } from "./noteWords";
import { clearNoteCarried } from "./noteAttach";
import { REWRITTEN, isRewrittenRefusal } from "./refusalWords";
import { noteWith } from "./lead";
import { signAnswer } from "./dictatedAnswer";
import { expectRev } from "./expect";
import { hapticNotify } from "../platform/haptics";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

/** The most messages a draft goes as (the hub's `DRAFT_MESSAGES_MOST`). */
export const MOST = 12;
const BETWEEN = "\n\n";

const key = (ask: string, part: string) => `${ask}\u0001${part}`;
const [edits, setEdits] = createSignal<Record<string, string[]>>({}, { ownedWrite: true });
const [why, setWhy] = createSignal<Record<string, string>>({}, { ownedWrite: true });
// A draft on its way: a second Send (a double click, the A key, another card) waits for the first, so it goes once.
const [sending, setSending] = createSignal<Record<string, true>>({}, { ownedWrite: true });
/** A draft's send is under way. */
export const isSending = (ask: string, part: string) => !!sending()[key(ask, part)];
const inFlight = new Set<string>();

/** The draft as it was raised (or as the hub keeps it now): its messages, else its text as one. */
export function raised(part: Row): string[] {
  const s = (part.spec ?? {}) as Row;
  const ms = (s.messages as string[] | undefined) ?? [];
  return ms.length ? [...ms] : [str(s.text)];
}

/** The draft's messages now: his edit, else as raised. */
export function messages(ask: string, part: Row): string[] {
  return edits()[key(ask, str(part.id))] ?? raised(part);
}

function put(ask: string, part: string, ms: string[] | null) {
  const k = key(ask, part);
  setEdits((all) => {
    const next = { ...all };
    if (ms) next[k] = ms;
    else delete next[k];
    return next;
  });
  setWhy((all) => {
    if (!(k in all)) return all;
    const next = { ...all };
    delete next[k];
    return next;
  });
}

const tidy = (ms: string[]) => ms.map((m) => m.trim()).filter(Boolean);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((m, i) => m === b[i]);

/** Edited: what would be sent differs from what was raised. */
export function edited(ask: string, part: Row): boolean {
  return !same(tidy(messages(ask, part)), tidy(raised(part)));
}

/**
 * Send: his words first, if he changed them (the hub then holds the yes to exactly them), then
 * the yes, with the note typed beside it. Refused, the yes is not given, the field says why and
 * the note stays. Whether the yes was taken. Felt under the finger (`quiet` leaves it to a caller feeling a whole
 * batch): success as the yes goes out, in the same call the copy draws it; a warning if it is refused, never success twice.
 * `sent`: called as the yes goes out, so a caller feeling a whole batch feels it then too.
 */
export async function sendDraft(ask: string, part: Row, opts?: { quiet?: boolean; sent?: () => void }): Promise<boolean> {
  const id = str(part.id);
  const k = key(ask, id);
  if (inFlight.has(k)) return false;
  const warn = (): false => {
    if (!opts?.quiet) hapticNotify("warning");
    return false;
  };
  const ms = tidy(messages(ask, part));
  if (!ms.length) {
    setWhy((w) => ({ ...w, [k]: t("inbox.draft.write") }));
    return warn();
  }
  // A file of the comment still on its way up: nothing is sent until it is.
  if (noteGoing(heldNow(ask, id))) {
    setWhy((w) => ({ ...w, [k]: NOTE_UPLOADING() }));
    return warn();
  }
  inFlight.add(k);
  setSending((s) => ({ ...s, [k]: true }));
  // The comment, as typed now: read before anything is awaited, so one let go of meanwhile (the part answered
  // elsewhere, a take-back) is never dropped from the yes, nor one typed after Send sent with it.
  // A spoken comment goes signed as dictated, as on every other path an answer takes (`dictatedAnswer.ts`).
  const note = signAnswer(heldOf(ask, id).dictated, { kind: "yes" }, noteSaid(noteWith({ kind: "yes" }, heldOf(ask, id).note), heldOf(ask, id)) || undefined).note;
  // The comment's files and references go with the yes, as with any answer.
  const carried = noteCarried(heldNow(ask, id));
  try {
    if (edited(ask, part)) {
      const r = await send("ask.edit", { ask, part: id, messages: ms }).answer;
      if (!r.ok) {
        setWhy((w) => ({ ...w, [k]: r.reason }));
        return warn();
      }
    }
    // The guard holds until the hub has answered the yes, so a second press cannot send it twice.
    const yes = withOnce(answering([ask], send("ask.answer", { ask, part: id, value: { kind: "yes" }, through: "web", ...(note ? { note } : {}), ...carried, ...expectRev(ask, id) }))).answer;
    // Sent: felt now, as the copy draws the yes, not once the hub answers.
    if (!opts?.quiet) hapticNotify("success");
    opts?.sent?.();
    put(ask, id, null);
    const r = await yes;
    if (!r.ok && isRewrittenRefusal(r.reason)) {
      // The refusal is the look: the next Send goes with the draft as it reads now.
      refusedAsRewritten(ask, id, REWRITTEN());
      setWhy((w) => ({ ...w, [k]: REWRITTEN() }));
    } else if (!r.ok) setWhy((w) => ({ ...w, [k]: r.reason }));
    else {
      hold(ask, id, { note: undefined, dictated: undefined });
      clearNoteCarried(ask, id);
    }
    return r.ok || warn();
  } catch {
    setWhy((w) => ({ ...w, [k]: t("inbox.notSent") }));
    return warn();
  } finally {
    inFlight.delete(k);
    setSending((s) => {
      const { [k]: _, ...rest } = s;
      return rest;
    });
  }
}

/** The field grows with its words to its full height, with no internal scroll. */
function fit(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  el.style.overflowY = "hidden";
}

/**
 * The draft, editable where it is shown. Enter is a new line; Cmd or Ctrl with Enter sends.
 * `class`: the board's own look for the text (`dr` on a card, `rp-p drf` on the ask's own screen).
 */
export function DraftEditor(props: { ask: string; part: Row; class: string; label: string }): JSX.Element {
  const id = () => str(props.part.id);
  const list = () => messages(props.ask, props.part);
  const fields: HTMLTextAreaElement[] = [];
  let focused = 0;
  const [editing, setEditing] = createSignal(false);
  const change = (ms: string[]) => put(props.ask, id(), same(ms, raised(props.part)) ? null : ms);
  const focus = (i: number, at?: number) =>
    queueMicrotask(() => {
      const f = fields[i];
      if (!f) return;
      f.focus();
      if (at !== undefined) f.setSelectionRange(at, at);
      fit(f);
    });
  const startEdit = (i = 0) => {
    setEditing(true);
    focus(i);
  };
  /** Split at the caret: the words after it start the next message (at the end, an empty one). */
  const split = () => {
    const ms = [...list()];
    if (ms.length >= MOST) return;
    const i = Math.min(focused, ms.length - 1);
    const f = fields[i];
    const at = editing() && f ? f.selectionStart : ms[i]!.length;
    const [head, tail] = [ms[i]!.slice(0, at).trimEnd(), ms[i]!.slice(at).trimStart()];
    ms.splice(i, 1, head, tail);
    change(ms);
    setEditing(true);
    focus(i + 1, 0);
  };
  const merge = (i: number) => {
    const ms = [...list()];
    if (i < 1) return;
    const at = ms[i - 1]!.trimEnd().length;
    ms.splice(i - 1, 2, [ms[i - 1]!.trimEnd(), ms[i]!.trimStart()].filter(Boolean).join(BETWEEN));
    change(ms);
    if (editing()) focus(i - 1, at);
  };
  const move = (i: number, by: number) => {
    const ms = [...list()];
    const j = i + by;
    if (j < 0 || j >= ms.length) return;
    [ms[i], ms[j]] = [ms[j]!, ms[i]!];
    change(ms);
    if (editing()) focus(j);
  };
  const several = () => list().length > 1;
  // "Uploading…" says why a Send waited: gone once the comment's files are up, never left as a refusal.
  const err = () => {
    const said = why()[key(props.ask, id())];
    return said === NOTE_UPLOADING() && !noteGoing(heldOf(props.ask, id())) ? undefined : said;
  };
  return (
    <div class={several() ? "dre many" : "dre"}>
      <ol class="drl" aria-label={props.label}>
        <For each={list()} keyed={false}>
          {(m, i) => (
            <li class="drm">
              <Show
                when={editing()}
                fallback={
                  <div
                    class={`${props.class} dri drp`}
                    tabindex="0"
                    role="region"
                    aria-label={several() ? t("inbox.draft.nth", { i: i + 1, n: list().length }) : props.label}
                    onDblClick={() => startEdit(i)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
                        e.preventDefault();
                        void sendDraft(props.ask, props.part);
                      }
                    }}
                  >
                    <MdWords text={m()} id={`dr-${props.ask}-${id()}-${i}`} class="drmd" />
                  </div>
                }
              >
                {(_editing) => {
                  // Each field drawn for an edit gets its words from it (a split, a merge, a move), never over what is
                  // being typed. The effect is made here, in the branch that draws the field: a ref callback may not
                  // make one (PRIMITIVE_IN_EFFECT_CALLBACK, which halts a dev build). The ref runs as the field is
                  // made, before any effect does. Taking an argument makes `<Show>` call this once per branch, untracked.
                  let field: HTMLTextAreaElement | undefined;
                  createEffect(m, (v) => {
                    const el = field;
                    if (!el) return;
                    if (el.value !== v) el.value = v;
                    fit(el);
                    requestAnimationFrame(() => fit(el));
                  });
                  return (
                    <textarea
                      class={`${props.class} dri`}
                      rows="1"
                      aria-label={several() ? t("inbox.draft.nth", { i: i + 1, n: list().length }) : props.label}
                      ref={(el) => {
                        field = el;
                        fields[i] = el;
                      }}
                      onFocus={() => (focused = i)}
                      onInput={(e) => {
                        const ms = [...list()];
                        ms[i] = e.currentTarget.value;
                        fit(e.currentTarget);
                        change(ms);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
                          e.preventDefault();
                          void sendDraft(props.ask, props.part);
                        }
                        // Backspace at the very start of a message joins it to the one before.
                        if (e.key === "Backspace" && i > 0 && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
                          e.preventDefault();
                          merge(i);
                        }
                      }}
                    />
                  );
                }}
              </Show>
              <Show when={several()}>
                <span class="drt">
                  <button type="button" class="ib" data-tip={t("inbox.draft.tipUp")} aria-label={t("inbox.draft.up", { n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}>
                    <Ic i="i-upc" class="ic s" />
                  </button>
                  <button type="button" class="ib" data-tip={t("inbox.draft.tipDown")} aria-label={t("inbox.draft.down", { n: i + 1 })} disabled={i === list().length - 1} onClick={() => move(i, 1)}>
                    <Ic i="i-down" class="ic s" />
                  </button>
                  <button type="button" class="ib" data-tip={i === 0 ? t("inbox.draft.tipJoin") : t("inbox.draft.tipMerge")} aria-label={i === 0 ? t("inbox.draft.join") : t("inbox.draft.merge", { from: i + 1, into: i })} onClick={() => merge(i === 0 ? 1 : i)}>
                    <Ic i="i-minus" class="ic s" />
                  </button>
                </span>
              </Show>
            </li>
          )}
        </For>
      </ol>
      <p class="drb">
        <button type="button" class="lk" onClick={() => (editing() ? setEditing(false) : startEdit(focused))}>
          {editing() ? t("inbox.draft.preview") : t("inbox.w.edit")}
        </button>
        <button type="button" class="lk" disabled={list().length >= MOST} onClick={split}>
          <Ic i="i-plus" class="ic s" />
          {t("inbox.draft.split")}
        </button>
        <Show when={edited(props.ask, props.part)}>
          <button type="button" class="lk" onClick={() => put(props.ask, id(), null)}>
            {t("inbox.draft.undoEdits")}
          </button>
        </Show>
      </p>
      <Show when={err()}>
        <p class="q fe" role="alert">
          {err()}
        </p>
      </Show>
    </div>
  );
}
