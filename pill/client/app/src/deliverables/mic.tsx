// The mic on a deliverable's note fields (Deliverables spec Open point 12: dictation in the note
// field). It is the app's own (Dictation's `VoiceButton`), handed in once at startup (`registerDeliverableMic`,
// App.tsx), so the surface stays free of the hub's line and the router: drawn on the server or in a page of its own
// (a test, a demo), it simply has no mic.
//
// And, handed in beside it (`registerDeliverableVoiceHost`), the composer's way of taking spoken words (waves/active
// #32206): while a field's mic records or writes down, the one live waveform bar (`VoiceBar`) has the field's row, the
// field kept mounted under it with its words, caret and attachments, and what the mic said (Nothing heard, No
// microphone access) a quiet line under it (`VoiceNotice`). Each field takes its own host (`useDeliverableVoice`):
// where none was handed in, one that never records, and the bare mic as before.

import type { JSX } from "@solidjs/web";

export interface DeliverableMicProps {
  /** The words written down, for the field to put at its cursor (`insertAt`). */
  onText: (words: string) => void;
  /** Where the file belongs: the thread and project the words are spoken from, never the screen's (`scoped`). */
  thread?: string;
  project?: string;
  scoped?: boolean;
  class?: string;
  /** The field's name, by the id of a visually hidden span saying it: the Speak button is described by it (several can
   * show at once). Never the field itself: a field's description reads its words, not its name. */
  describedBy?: string;
  /** Told whether the mic records or writes its words down now (false once it goes): a folding field stays open. */
  onActive?: (active: boolean) => void;
  /** Raised by its field as the member types, sends or closes it: what the mic said last (why nothing came) goes. */
  dismiss?: number;
  /** The mic's owner id: its field's voice host's (`useDeliverableVoice`), so the bar it draws is this mic's. */
  id?: string;
  /** A composer's mic: its bar draws the wave, so the mic draws none of its own and says nothing beside itself. */
  quiet?: boolean;
}

/** One field's mic, as the app's composer takes spoken words (`dictation/voiceHost.ts`'s `VoiceHost`). */
export interface DeliverableVoiceHost {
  /** The mic's owner id ("" where no host was handed in). */
  mic: string;
  /** This mic's phase: "idle", "starting", "recording" or "working". */
  phase: () => string;
  /** Whether this mic records or writes down now: the bar has the row, and nothing is sent from under it. */
  on: () => boolean;
  /** What this mic said last (shown once the bar is gone), or "". */
  notice: () => string;
  /** Puts what this mic said away (a typed edit, a send). */
  clearNotice: () => void;
}

/** What a field focuses: a textarea or an input. */
type Focusable = { focus: (o?: FocusOptions) => void } | null | undefined;

/** The app's composer parts, handed in once (`dictation/voiceHost.ts`). Methods: the app's own types fit them. */
export interface DeliverableVoiceKit {
  useVoiceHost(): DeliverableVoiceHost;
  VoiceBar(props: { host: DeliverableVoiceHost; field: () => Focusable }): JSX.Element;
  VoiceNotice(props: { host: DeliverableVoiceHost; class?: string }): JSX.Element;
}

let kit: DeliverableVoiceKit | null = null;

/** Hands the surface the app's composer parts (App.tsx, beside the mic); `null` takes them away again (tests). */
export function registerDeliverableVoiceHost(k: DeliverableVoiceKit | null): void {
  kit = k;
}

/** Whether the composer's parts were handed in: the fields' mics are quiet and their bar takes the row. */
export function hasDeliverableVoice(): boolean {
  return kit !== null && mic !== null;
}

/** A host that never records: where no composer's parts were handed in. */
const IDLE: DeliverableVoiceHost = { mic: "", phase: () => "idle", on: () => false, notice: () => "", clearNotice: () => {} };

/** A field's own voice host (one per field): its mic's id, and whether that mic records or writes down now. */
export function useDeliverableVoice(): DeliverableVoiceHost {
  return kit && mic ? kit.useVoiceHost() : IDLE;
}

/** The live waveform bar across the field's row while its mic records or writes down; nothing otherwise. */
export function DeliverableVoiceBar(props: { host: DeliverableVoiceHost; field: () => Focusable }): JSX.Element {
  const K = kit;
  if (!K || !props.host.mic) return null;
  return <K.VoiceBar host={props.host} field={props.field} />;
}

/** What the field's mic said last, a quiet line under the field once its bar is gone. */
export function DeliverableVoiceNotice(props: { host: DeliverableVoiceHost; class?: string }): JSX.Element {
  const K = kit;
  if (!K || !props.host.mic) return null;
  return <K.VoiceNotice host={props.host} class={props.class} />;
}

/** Where a deliverable's words are spoken from: the file's thread and project. */
export interface SpokenFromFile {
  thread?: string;
  project?: string;
}

let mic: ((props: DeliverableMicProps) => JSX.Element) | null = null;

/** Hands the surface the app's mic; `null` takes it away again (tests). */
export function registerDeliverableMic(m: ((props: DeliverableMicProps) => JSX.Element) | null): void {
  mic = m;
}

/** Whether the app handed in a mic: where none was, the fields are laid out as they were without one. */
export function hasDeliverableMic(): boolean {
  return mic !== null;
}

/**
 * The mic, scoped to the file: nothing where none was handed in. `describedBy`: the id of the hidden name of the field it
 * writes into; `dismiss`: the field's count of edits, sends and closes (`DeliverableMicProps`). `host`: the field's
 * voice host, whose id and quiet the mic takes where the composer's parts were handed in (else the bare mic, as before:
 * a page that hands in a mic alone).
 */
export function DeliverableMic(props: { onText: (words: string) => void; from?: SpokenFromFile; describedBy?: string; onActive?: (active: boolean) => void; dismiss?: number; host?: DeliverableVoiceHost; class?: string }): JSX.Element {
  const M = mic;
  if (!M) return null;
  const voiced = !!kit && !!props.host?.mic;
  return (
    <M
      onText={(w) => props.onText(w)}
      thread={props.from?.thread || undefined}
      project={props.from?.project || undefined}
      scoped describedBy={props.describedBy}
      id={voiced ? props.host!.mic : undefined}
      quiet={voiced || undefined}
      class={props.class}
      dismiss={props.dismiss}
      onActive={(a) => props.onActive?.(a)}
    />
  );
}
