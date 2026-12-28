// Step 3, "Say hello" (7.7; 8.2). What shows follows the catalog's `pairing.mode`: a link, a QR and the command to send
// (Telegram), a phrase to text to the line (iMessage), a first message in the app's own chat (WhatsApp). The wait is
// the client asking again (`channel.pair_finish`, held about 20 seconds a time): no webhook anywhere. Each state has its
// sentence: starting, waiting with its countdown, expired, voided, cancelled, failed, and no answer in 15 seconds;
// "Skip for now" where pairing is not required. Nothing here is ever called "Fix" (ruling 2).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Spin } from "../../kit/Button";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { CopyBox } from "./HowTo";
import { Qr } from "./Qr";
import { Acts } from "./Step";
import type { Hello, SetupEvent } from "./setupModel";
import { WORDS, addressWords, newShowButton, openButton, pairNoAnswer, showLeft, startingText, stoppedText, waitingText } from "./setupWords";
import type { Entry, PairingShow } from "./setupWords";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";

/** Where "Open ..." goes while waiting: the link itself, Messages with the phrase, or the app's chat. Only a safe scheme. */
export function openLink(mode: Entry["pairing"]["mode"], show: PairingShow | null, chatUrl: string | null): string | null {
  const safe = (u: string | null | undefined) => (u && /^(https:|tg:)/i.test(u) ? u : null);
  if (mode === "link_or_code") return safe(show?.value);
  if (mode === "code" && show?.to) return `sms:${show.to}&body=${encodeURIComponent(show.code ?? (show.kind === "code" ? show.value : ""))}`;
  if (mode === "first_message") return safe(chatUrl);
  return null;
}

/** What a stopped hello says and its one way on. */
function stopped(h: Extract<Hello, { kind: "stopped" }>, e: Entry): { text: string; button: string } {
  if (h.state === "no_answer") return pairNoAnswer(e);
  if (h.state === "rejected") return stoppedText("failed", e, e.pairing.mode);
  return stoppedText(h.state, e, e.pairing.mode, h.reason);
}

export function HelloStep(props: { entry: Entry; hello: Hello; now: number; chatUrl: string | null; dispatch: (ev: SetupEvent) => void; onCancel: () => void; say: (text: string) => void }): JSX.Element {
  const e = () => props.entry;
  const mode = () => e().pairing.mode;
  const app = () => (mode() === "link_or_code" ? "Telegram" : mode() === "code" ? t("assistant.set.messagesApp") : e().name);
  const cancel = () => (
    <Btn kind={phone() ? "quiet" : ""} onClick={() => props.onCancel()}>
      {WORDS.cancelSetup}
    </Btn>
  );
  const skip = () => (
    <Show when={!e().pairing.required}>
      <Btn kind={phone() ? "quiet" : ""} onClick={() => props.dispatch({ t: "skip" })}>
        {WORDS.skip}
      </Btn>
    </Show>
  );
  return (
    <div class="uw-hello" data-state={props.hello.kind}>
      <Show when={props.hello.kind === "starting"}>
        <div class="uw-hello-m">
          <p class="uw-wait">
            <Spin label={startingText(mode(), e())} />
            <span>{startingText(mode(), e())}</span>
          </p>
          <div class="uw-quiet">{cancel()}</div>
        </div>
      </Show>
      <Show when={props.hello.kind === "stopped" ? (props.hello as Extract<Hello, { kind: "stopped" }>) : null}>
        {(h) => (
          <div class="uw-hello-m">
            <p class="uw-fault" role="alert">
              <Ic i="i-warn" class="u-ic" />
              <span>{stopped(h(), e()).text}</span>
            </p>
            <Acts>
              <Btn kind="pri" onClick={() => props.dispatch({ t: "new_show" })}>
                {stopped(h(), e()).button}
              </Btn>
              {/* "Cancel setup" stays on both frames: a stopped hello on the phone is never a dead end. */}
              {cancel()}
            </Acts>
          </div>
        )}
      </Show>
      <Show when={props.hello.kind === "waiting" ? (props.hello as Extract<Hello, { kind: "waiting" }>) : null}>
        {(h) => {
          const show = () => h().show;
          const code = () => show()?.code ?? (show()?.kind === "code" ? show()!.value : null);
          const link = () => openLink(mode(), show(), props.chatUrl);
          const left = () => (show() ? showLeft(show()!, h().at, props.now) : 0);
          const timed = () => !!show() && (typeof show()!.expires_at === "number" || typeof show()!.ttl_ms === "number");
          // A QR helps when the phone is another device; a QR-only show is a QR on both frames.
          const qrText = () => (show()?.kind === "qr" ? show()!.value : !phone() ? link() : null);
          return (
            <>
              <div class="uw-hello-m">
                <Show when={e().pairing.hint}>
                  <p class="uw-lead">{e().pairing.hint}</p>
                </Show>
                <Show when={mode() === "code" && show()}>
                  <Show when={show()!.to}>
                    {(to) => (
                      <div class="uw-copy">
                        <span class="uw-copy-l">{t("assistant.set.textTo")}</span>
                        <CopyBox value={to()} shown={addressWords(to())} label={t("assistant.set.copyNumber")} />
                      </div>
                    )}
                  </Show>
                  <Show when={code()}>
                    {(c) => (
                      <div class="uw-copy">
                        <span class="uw-copy-l">{t("assistant.set.phrase")}</span>
                        <CopyBox value={c()} label={t("assistant.set.copyPhrase")} />
                      </div>
                    )}
                  </Show>
                </Show>
                <Show when={mode() === "link_or_code" && show()}>
                  <Show when={show()!.to}>
                    {(to) => (
                      <dl class="u-facts uw-fact">
                        <div>
                          <dt>{t("assistant.set.bot")}</dt>
                          <dd>{to()}</dd>
                        </div>
                      </dl>
                    )}
                  </Show>
                  <Show when={show()!.code}>
                    {(c) => (
                      <div class="uw-copy">
                        <span class="uw-copy-l">{t("assistant.set.orSend")}</span>
                        <CopyBox value={c()} label={t("assistant.set.copyCommand")} />
                      </div>
                    )}
                  </Show>
                </Show>
                <Acts>
                  <Show when={link()}>
                    {(href) => (
                      <a class="u-btn pri uw-open" href={href()} target={mode() === "code" ? undefined : "_blank"} rel="noreferrer noopener">
                        <Ic i="i-open" class="u-ic" />
                        <span>{openButton(e(), mode())}</span>
                      </a>
                    )}
                  </Show>
                  <Show when={phone()}>{skip()}</Show>
                </Acts>
                <p class="uw-wait">
                  <Spin label={waitingText(mode(), left())} />
                  {/* The time left is for the eye: read out, it would speak every second. */}
                  <span aria-hidden={timed() ? "true" : undefined}>{waitingText(mode(), left())}</span>
                </p>
                <div class="uw-quiet">
                  <Show when={show()}>
                    <Btn
                      kind={phone() ? "quiet" : ""}
                      onClick={() => {
                        props.dispatch({ t: "new_show" });
                        props.say(WORDS.newPhraseMade.replace("phrase", newShowButton(mode()).replace(/^New /, "")));
                      }}
                    >
                      {newShowButton(mode())}
                    </Btn>
                  </Show>
                  <Show when={!phone()}>{skip()}</Show>
                  {cancel()}
                </div>
              </div>
              <Show when={qrText()}>{(text) => <Qr text={text()} app={app()} only={show()?.kind === "qr"} />}</Show>
            </>
          );
        }}
      </Show>
    </div>
  );
}
