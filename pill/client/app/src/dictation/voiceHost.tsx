// A field that takes its words spoken, as the composer does (waves/active #32206): its mic (`VoiceButton` `quiet`),
// and while that mic records or writes down, the one bar (`VoiceComposerBar`) across the field's row, the field kept
// mounted under it (hidden, with its words and caret). What a mic said (Nothing heard, No microphone access) is a quiet
// line under the field once the bar is gone. One recording at a time, wherever it was started (`record.ts`). Escape is
// the recording's first wherever the focus went (`VoiceComposerBar`'s window listener): a host's own Escape (fold, close,
// leave) leaves the key be while its mic is on, and is the second one's.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { newMicId } from "./VoiceButton";
import { VoiceComposerBar } from "./VoiceComposerBar";
import { cancel, clearSaid, owner, phase, said } from "./record";
import type { Phase } from "./record";

/** One field's mic: its owner id, and what its recording is doing now. */
export interface VoiceHost {
  /** The mic's owner id: pass it to the field's `VoiceButton` (`id`). */
  mic: string;
  /** This mic's phase: idle while another mic records, or none. */
  phase: () => Phase;
  /** Whether this mic records or writes down now: the bar has the row. */
  on: () => boolean;
  /** What this mic said last (shown once the bar is gone), or "". */
  notice: () => string;
  /** Puts what this mic said away (a typed edit, a send). */
  clearNotice: () => void;
}

/** A field's mic, its own: the recording it draws its bar for is this one's alone. */
export function useVoiceHost(): VoiceHost {
  const mic = newMicId();
  const ph = (): Phase => (owner() === mic ? phase() : "idle");
  const on = () => ph() !== "idle";
  return {
    mic,
    phase: ph,
    on,
    notice: () => (!on() && said()?.owner === mic ? said()!.why : ""),
    clearNotice: () => clearSaid(mic),
  };
}

/** The field the focus goes back to: a textarea or an input, or whatever focuses. */
type Focusable = { focus: (o?: FocusOptions) => void } | null | undefined;

/** Whether nothing holds the focus now (the bar went with it). */
const unfocused = () => !document.activeElement || document.activeElement === document.body;

/**
 * The bar while the host's mic records or writes down. Cancel (or Escape) drops the recording and gives the field
 * the focus with its words as they were; once the bar is gone with the focus in it (the words landed, nothing heard),
 * the field takes it back, unless the member moved it elsewhere.
 */
export function VoiceBar(props: { host: VoiceHost; field: () => Focusable }): JSX.Element {
  const back = () => props.field()?.focus({ preventScroll: true });
  return (
    <Show when={props.host.on()}>
      <VoiceComposerBar phase={props.host.phase()} onCancel={() => (cancel(), queueMicrotask(back))} onLeave={() => unfocused() && back()} />
    </Show>
  );
}

/** What the host's mic said last, a quiet line under its field once the bar is gone. */
export function VoiceNotice(props: { host: VoiceHost; class?: string }): JSX.Element {
  return (
    <Show when={props.host.notice()}>
      <p class={props.class ? `vcw ${props.class}` : "vcw"} role="status">
        {props.host.notice()}
      </p>
    </Show>
  );
}

/**
 * Whether the recording going now (or being written down) is a mic's inside `root`: a view's send, approve or answer
 * buttons wait while it is (disabled, and their submit refuses), so nothing goes from under a recording. Reactive: it
 * reads the recording's owner and phase.
 */
export function dictatingIn(root: Node | null | undefined): boolean {
  const who = owner();
  if (!who || phase() === "idle" || !root || typeof document === "undefined") return false;
  const mic = document.querySelector(`[data-mic="${CSS.escape(who)}"]`);
  return !!mic && root.contains(mic);
}
