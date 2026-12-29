// Play on an agent's reply or an ask: reads it aloud in the chosen voice,
// never by itself, and when it has been read to the end it listens for the
// answer (unless Settings says not to). The answer goes where a typed one
// would: the thread's composer send, or the ask's answer in words.

import { Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/voice";
import { useModel } from "../model";
import { send, useRow } from "../sync";
import { droppedHere, predictedHere } from "../thread/pending";
import { Ic } from "../ui";
import { askDictationSetup, spokenFrom } from "../dictation/VoiceButton";
import { playAloudPlan } from "../dictation/context";
import type { SpokenFrom } from "../dictation/context";
import { cancel, configured, owner, phase, since, stop, toggle } from "../dictation/record";
import { withDictationSignature } from "../dictation/signature";
import { canSpeak, speak, speaker, stopSpeaking } from "./speak";
import { onPark, useParked } from "../thread/parked";

let made = 0;

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export interface ReadAloud {
  voice: string | null;
  rate: number;
  listen_after: boolean;
}

/** The workspace's read-aloud choice, with its defaults. */
export function readAloudOf(row: Record<string, unknown> | undefined): ReadAloud {
  const r = (row?.read_aloud ?? {}) as Partial<ReadAloud>;
  return {
    voice: typeof r.voice === "string" && r.voice ? r.voice : null,
    rate: typeof r.rate === "number" ? r.rate : 1,
    listen_after: r.listen_after !== false,
  };
}

/**
 * `thread`: where a spoken answer is sent. `from`: where it is spoken from (an ask's thread and project), for the
 * dictation's vocabulary alone: it never makes it listen, nor sends anything.
 */
export function PlayAloud(props: { text: () => string; thread?: string; from?: SpokenFrom; onAnswer?: (text: string) => void; label?: string }): JSX.Element {
  const me = `play-${(++made).toString(36)}`;
  const m = useModel();
  const dictation = useRow("dictation", () => "dictation");
  const [now, setNow] = createSignal(Date.now());
  const reading = () => speaker() === me;
  const listening = () => owner() === me && phase() === "recording";
  const writing = () => owner() === me && (phase() === "working" || phase() === "starting");
  // The clock ticks only while it listens for the answer: idle, it keeps no timer. On a memo, so the interval is
  // armed once per listen, not again at every read of what it depends on.
  const ticking = createMemo(listening);
  createEffect(ticking, (on) => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  });
  // Gone, or its thread put out of sight (another opened over it): nothing is read out, nor listened for, from there.
  const hush = () => {
    if (untrack(reading)) stopSpeaking();
    if (untrack(owner) === me) cancel();
  };
  onCleanup(hush);
  onPark(useParked(), hush);
  const plan = () => playAloudPlan({ thread: props.thread, from: props.from, onAnswer: props.onAnswer });
  const answer = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const to = plan().sendTo;
    // An ask's answer is handed over as spoken (its caller marks it dictated, and it is signed after any notes join it).
    if (props.onAnswer) props.onAnswer(t);
    else if (to) {
      // Spoken, so signed as dictated (`dictation/signature.ts`), as a dictated message from the composer is.
      // Queued in the device's copy under this command's id until the hub's row holds it under its own (thread/pending.ts).
      const sent = send("thread.send", { thread: to, text: withDictationSignature(t) });
      predictedHere(sent.id);
      sent.answer.then((a) => a.ok || droppedHere(sent.id)).catch(() => droppedHere(sent.id));
    }
  };
  const listen = () => {
    if (phase() !== "idle") return;
    void toggle(me, dictation(), answer, askDictationSetup, spokenFrom(plan().from));
  };
  const play = () => {
    if (reading()) return stopSpeaking();
    const choice = readAloudOf(m.workspace());
    speak(me, props.text(), choice, (whole) => {
      // Listening after is only for dictation that is set up: reading to the
      // end never opens its setup by itself.
      if (whole && choice.listen_after && plan().listenAfter && configured(dictation())) listen();
    });
  };
  return (
    <Show when={canSpeak()}>
      <Switch
        fallback={
          <button type="button" class={{ ib: true, plb: true, on: reading() }} aria-label={reading() ? t("voice.aloud.stop") : (props.label ?? t("voice.aloud.read"))} aria-pressed={reading() ? "true" : "false"} title={reading() ? t("voice.aloud.stop") : (props.label ?? t("voice.aloud.read"))} onClick={play}>
            <Ic i={reading() ? "i-stop" : "i-speak"} class={reading() ? "ic s sq" : "ic s"} />
          </button>
        }
      >
        <Match when={listening() || writing()}>
          {/* Only the words are a live region (never the clock, nor Send and Cancel: a control in one is never made inert
              behind a modal). */}
          <span class="pll">
            <span class="plt" role="status" aria-live="polite">{t(writing() ? "voice.aloud.writing" : "voice.aloud.listening")}</span>
            <Show when={listening()}>
              <span class="q num">{clock(now() - since())}</span>
              <button type="button" class="btn pri" onClick={() => stop()}>
                {t("voice.aloud.send")}
              </button>
              <button type="button" class="ib" aria-label={t("voice.aloud.cancel")} onClick={() => cancel()}>
                <Ic i="i-x" class="ic s" />
              </button>
            </Show>
          </span>
        </Match>
      </Switch>
    </Show>
  );
}
