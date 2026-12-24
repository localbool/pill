// The text editor Markdown, code and plain text open in for Edit: a plain `<textarea>` (no editor library, so nothing
// is added to the app's download), monospace, its own undo (`TextHistory`: Cmd/Ctrl+Z, Shift+Cmd+Z, Ctrl+Y and the
// browser's own Undo and Redo; a word an input method composes is one step), Tab and Shift+Tab indenting the lines
// chosen, Return keeping the line's indent in code, and Escape handing the keyboard back. Code shows its line numbers
// beside it, scrolled with the text and counted from each change; Markdown wraps as prose does, with none.

import { Show, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { TextHistory, endsIn, indentText, lineNumbers } from "./textEdit";
import type { Sel } from "./textEdit";

/** What the adapter that opened the editor can ask of it. */
export interface TextEditorApi {
  focus: () => void;
  undo: () => void;
  redo: () => void;
  /** Where the caret and the scroll are, and whether it has the keyboard, for the mount a save opens. */
  place: () => { start: number; end: number; top: number; left: number; focused: boolean };
  /** Something is being typed through an input method: a save waits. */
  composing: () => boolean;
}

export interface TextEditorProps {
  /** The text it opens with (`\n` line ends). Later edits are its own: the text is not set again from here. */
  initial: string;
  label: string;
  /** Code: line numbers, no wrap, Return keeps the indent. Markdown and prose: wrapped, no numbers. */
  code: boolean;
  history: TextHistory;
  onChange: (text: string) => void;
  /** Undo and Redo may (or may no longer) be pressed. */
  onHistory?: (canUndo: boolean, canRedo: boolean) => void;
  onEscape?: () => void;
  api?: (api: TextEditorApi) => void;
  /** Where to open: the caret, the scroll, and whether to take the keyboard. */
  at?: { start: number; end: number; top: number; left: number; focused: boolean } | null;
  readOnly?: boolean;
}

const linesIn = (text: string): number => endsIn(text) + 1;

export function TextEditor(props: TextEditorProps): JSX.Element {
  let ta: HTMLTextAreaElement | undefined;
  let gutter: HTMLPreElement | undefined;
  /** The text as last seen: the one a change is measured from. */
  let text = props.initial;
  /** The choice before the change being typed. */
  let before: Sel = [0, 0];
  /** An input method is composing: its updates are one change, taken when it ends. */
  let composing = false;
  /** The line count, held plainly as well as signalled: each change counts on from it (Solid 2 flushes writes later). */
  let lineCount = linesIn(props.initial);
  const [lines, setLines] = createSignal(lineCount, { ownedWrite: true });
  const numbers = lineNumbers();

  const told = () => props.onHistory?.(props.history.canUndo, props.history.canRedo);
  const sel = (): Sel => (ta ? [ta.selectionStart, ta.selectionEnd] : [0, 0]);

  /** The field's text taken as the new text: one undo step, the line count, the adapter told. */
  const took = (after: Sel = sel()) => {
    if (!ta) return;
    const next = ta.value;
    if (next === text) return;
    const c = props.history.record(text, next, before, after, Date.now());
    // Counted from the change, not the whole text again.
    if (props.code && c) setLines((lineCount += endsIn(c.inserted) - endsIn(c.removed)));
    text = next;
    before = after;
    props.onChange(next);
    told();
  };

  /** A text put in the field by the editor itself (an indent, an undo), with the choice after it. */
  const put = (next: string, s: Sel) => {
    if (!ta) return;
    ta.value = next;
    ta.setSelectionRange(s[0], s[1]);
  };

  const step = (redo: boolean) => {
    if (!ta || props.readOnly) return;
    const r = redo ? props.history.redo(text) : props.history.undo(text);
    if (!r) return;
    put(r.text, r.sel);
    text = r.text;
    before = r.sel;
    if (props.code) setLines((lineCount = linesIn(r.text)));
    props.onChange(r.text);
    told();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!ta) return;
    if (e.isComposing || e.keyCode === 229) return;
    before = sel();
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && !e.altKey && k === "z") {
      e.preventDefault();
      step(e.shiftKey);
      return;
    }
    if (e.ctrlKey && !e.metaKey && !e.altKey && k === "y") {
      e.preventDefault();
      step(true);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      props.onEscape?.();
      return;
    }
    if (props.readOnly) return;
    if (e.key === "Tab" && !mod && !e.altKey) {
      e.preventDefault();
      const r = indentText(ta.value, ta.selectionStart, ta.selectionEnd, e.shiftKey);
      put(r.text, [r.start, r.end]);
      took([r.start, r.end]);
      return;
    }
    // Return in code keeps the line's indent.
    if (props.code && e.key === "Enter" && !mod && !e.altKey && !e.shiftKey) {
      const v = ta.value;
      const s = ta.selectionStart;
      const lineStart = v.lastIndexOf("\n", s - 1) + 1;
      const indent = /^[ \t]*/.exec(v.slice(lineStart, s))?.[0] ?? "";
      if (!indent) return;
      e.preventDefault();
      const ins = `\n${indent}`;
      put(v.slice(0, s) + ins + v.slice(ta.selectionEnd), [s + ins.length, s + ins.length]);
      took();
    }
  };

  const onBeforeInput = (e: InputEvent) => {
    // The browser's own Undo and Redo (its Edit menu, a shake on a phone) go through this editor's history.
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
      e.preventDefault();
      step(e.inputType === "historyRedo");
      return;
    }
    // An input method's updates are one change: the choice before it is the one it began on.
    if (!composing) before = sel();
  };

  const syncGutter = () => {
    if (gutter && ta) gutter.style.transform = `translateY(${-ta.scrollTop}px)`;
  };

  props.api?.({
    focus: () => ta?.focus({ preventScroll: true }),
    undo: () => step(false),
    redo: () => step(true),
    place: () => ({ start: ta?.selectionStart ?? 0, end: ta?.selectionEnd ?? 0, top: ta?.scrollTop ?? 0, left: ta?.scrollLeft ?? 0, focused: typeof document !== "undefined" && document.activeElement === ta }),
    composing: () => composing,
  });

  onSettled(() => {
    if (!ta) return;
    ta.value = text;
    const at = props.at;
    if (at) {
      const n = ta.value.length;
      ta.setSelectionRange(Math.min(at.start, n), Math.min(at.end, n));
      ta.scrollTop = at.top;
      ta.scrollLeft = at.left;
      if (at.focused) ta.focus({ preventScroll: true });
      syncGutter();
    }
    told();
  });
  onCleanup(() => {
    ta = undefined;
  });

  return (
    <div class="dla-ed" data-code={props.code ? "" : undefined}>
      <Show when={props.code}>
        <div class="dla-ed-gutter" aria-hidden="true">
          <pre ref={(el) => (gutter = el)}>{numbers(lines())}</pre>
        </div>
      </Show>
      <textarea
        ref={(el) => (ta = el)}
        class="dla-ed-text"
        aria-label={props.label}
        aria-multiline="true"
        aria-keyshortcuts="Meta+S Control+S Meta+Z Control+Z"
        wrap={props.code ? "off" : "soft"}
        autocorrect={props.code ? "off" : undefined}
        spellcheck={props.code ? "false" : "true"}
        autocapitalize="off"
        autocomplete="off"
        readonly={props.readOnly}
        onKeyDown={onKeyDown}
        onBeforeInput={onBeforeInput}
        onInput={(e) => {
          // Mid-composition the text holds a word not yet chosen: taken once, as one undo step, when it is.
          if (!composing && !(e as InputEvent).isComposing) took();
        }}
        onCompositionStart={() => {
          before = sel();
          composing = true;
        }}
        onCompositionEnd={() => {
          composing = false;
          took();
        }}
        onScroll={syncGutter}
      />
    </div>
  );
}
