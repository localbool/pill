// Reading words aloud with the device's own voices (Web Speech), in the
// voice and pace chosen in Settings. Nothing is ever read unless the person
// pressed Play. Only voices that run on this device are used: a voice of
// the browser's that speaks through a service would send the words off the
// device, so it is never offered, never picked, and never left as the
// default. Long text goes as sentences, since some engines stop a long
// utterance part way through.

import { createSignal } from "solid-js";
import { pieces, sayable } from "./words";

export { askSpoken, pieces, sayable } from "./words";

export interface Voice {
  name: string;
  lang: string;
  local: boolean;
}

const synth = (): SpeechSynthesis | null => (typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null);

/** Whether this device can read aloud at all, with a voice of its own. */
export const canSpeak = () => !!synth() && typeof SpeechSynthesisUtterance !== "undefined" && voices().length > 0;

/**
 * The voice to read with: the one chosen if it runs on this device, else
 * one that does in the device's language, else any that does. None: the
 * words are not read.
 */
export function localVoice(all: Array<Pick<SpeechSynthesisVoice, "name" | "lang" | "localService">>, chosen: string | null | undefined, lang: string): number {
  const local = all.map((v, i) => [v, i] as const).filter(([v]) => v.localService);
  const by = (f: (v: (typeof local)[number][0]) => boolean) => local.find(([v]) => f(v))?.[1];
  const base = lang.toLowerCase().split("-")[0] ?? "";
  return by((v) => !!chosen && v.name === chosen) ?? by((v) => v.lang.toLowerCase() === lang.toLowerCase()) ?? by((v) => v.lang.toLowerCase().split("-")[0] === base) ?? local[0]?.[1] ?? -1;
}

const [voiceList, setVoiceList] = createSignal<Voice[]>([], { ownedWrite: true });
let listening = false;
function loadVoices(): void {
  const s = synth();
  if (!s) return;
  setVoiceList(
    s
      .getVoices()
      .filter((v) => v.localService)
      .map((v) => ({ name: v.name, lang: v.lang, local: true }))
      .sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)),
  );
  if (!listening) {
    listening = true;
    s.addEventListener?.("voiceschanged", loadVoices);
  }
}

/** The voices this device has, loaded on first ask. */
export function voices(): Voice[] {
  if (!listening) loadVoices();
  return voiceList();
}

/** Who is speaking now: the Play button's id, or null. */
const [speaker, setSpeaker] = createSignal<string | null>(null, { ownedWrite: true });
export { speaker };

export interface SpeakOptions {
  voice?: string | null;
  rate?: number;
}

/**
 * Reads `text` aloud for `who`; `onEnd(true)` when it was read to the end,
 * `onEnd(false)` when it was stopped or failed. Starting another stops this one.
 */
export function speak(who: string, text: string, opts: SpeakOptions, onEnd: (whole: boolean) => void): void {
  const s = synth();
  const parts = pieces(sayable(text));
  if (!s || !canSpeak() || !parts.length) return onEnd(false);
  stopSpeaking();
  const all = s.getVoices();
  const voice = all[localVoice(all, opts.voice, typeof navigator !== "undefined" ? navigator.language : "en")];
  // No voice of this device's own: nothing is read, rather than through a service.
  if (!voice) return onEnd(false);
  let i = 0;
  let done = false;
  const finish = (whole: boolean) => {
    if (done) return;
    done = true;
    if (speaker() === who) setSpeaker(null);
    current = null;
    onEnd(whole);
  };
  const next = () => {
    if (done) return;
    if (i >= parts.length) return finish(true);
    const u = new SpeechSynthesisUtterance(parts[i++]!);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = Math.min(2, Math.max(0.5, opts.rate ?? 1));
    u.onend = next;
    u.onerror = () => finish(false);
    s.speak(u);
  };
  current = { who, stop: () => finish(false) };
  setSpeaker(who);
  next();
}

let current: { who: string; stop: () => void } | null = null;

/** Stops whatever is being read. */
export function stopSpeaking(): void {
  const c = current;
  current = null;
  c?.stop();
  synth()?.cancel();
}
