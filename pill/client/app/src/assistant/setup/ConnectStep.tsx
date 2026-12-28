// Step 2, "Connect" (7.7; 8.2), one column on both frames: "Before you connect" (the catalog's steps), the keys and the
// settings that are required, "More settings" for the rest, "Connect" on the start edge, the trouble under it, and the
// tips as "Good to know"; then the line picker when the account has lines. Connect is `channel.check`, sent with the
// keys read from their inputs at that moment and nowhere else (`ChannelSetup`).
//
// While it asks: "Asking {X}…" on the button, the fields read only, "This can take up to 15 seconds." A trouble the
// client finds itself (an empty required field, a wrong shape) never asks. Each of the hub's eight troubles has its
// sentence at its field or under the button (`checkTrouble`); a rate limit counts down with Connect `aria-disabled`;
// "Save without checking" shows where the check could not run. No control reads "Fix" (ruling 2).
//
// A plugin attached by hand that no channel uses offers "Remove plugin" under the form, apart from Connect's actions:
// it asks first, and the hub's refusal shows in the question.
//
// The fields are keyed by name: the catalog read again behind a refusal replaces every entry, and a key typed and not
// yet checked lives only in its input, so an input drawn again would lose it.

import { For, Show, createSignal, flush } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Spin } from "../../kit/Button";
import { Fold } from "../../kit/Fold";
import { Confirm } from "../../kit/Sheet";
import { Note } from "../../kit/States";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { GoodToKnow, HowTo } from "./HowTo";
import { KeyField } from "./KeyField";
import { LinePicker } from "./LinePicker";
import { Acts } from "./Step";
import type { SetupEvent, SetupState } from "./setupModel";
import { WORDS, askingButton, cantRemove, keysOf, movingNote, rateLimitText, who } from "./setupWords";
import type { Checked, Entry, Trouble } from "./setupWords";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";

/** What the page gives step 2: the typed settings, the troubles to show, and what its buttons do. */
export interface ConnectCtl {
  /** The settings as typed, by name (never a key). */
  values: Record<string, string>;
  setValue: (name: string, v: string) => void;
  /** A key's input, kept by the page so the key is read only when a command carrying it is sent. */
  register: (name: string, el: HTMLInputElement | HTMLSelectElement | null) => void;
  /** Troubles at fields: the client's own, or the hub's. */
  fields: Record<string, string>;
  trouble: Trouble | null;
  /** When Connect may be pressed again after a rate limit (ms since the epoch), and the clock. */
  retryAt: number;
  now: number;
  /** A save the hub refused: its own words, under the button. */
  saveWhy: string;
  /** The keys the hub keeps already: empty keeps them. */
  kept: ReadonlySet<string>;
  more: boolean;
  setMore: (open: boolean) => void;
  /** The last answer that passed, for the line picker's accepted line. */
  checked: Checked | null;
  /** A rate limit's first sentence: the hub's reason, else "{X} asked to slow down." */
  rateFirst: string;
  /** The plugin moved from, in words, while the channel moves provider. */
  movingFrom: string;
  /** "Remove plugin" is offered: attached by hand, no channel on it (`pluginRemovable`). */
  removable: boolean;
  /** Removes the plugin: the hub's refusal in its words, else null (removed, here or elsewhere: `removed` follows). */
  removePlugin: () => Promise<string | null>;
  /** The plugin gone and its question closed: the page moves on to step 1. */
  removed: () => void;
  connect: () => void;
  saveWithoutChecking: () => void;
  keepProvider: () => void;
  dispatch: (ev: SetupEvent) => void;
}

/** A field as step 2 draws it: a key, or a setting. */
type FieldSpec = { name: string; label: string; kind: string; hint?: string | null; placeholder?: string | null; required: boolean; options?: Entry["settings"][number]["options"] };

export function ConnectStep(props: { entry: Entry; state: SetupState; ctl: ConnectCtl }): JSX.Element {
  let root: HTMLDivElement | undefined;
  let removeBtn: HTMLButtonElement | undefined;
  const e = () => props.entry;
  const c = () => props.ctl;
  const asking = () => props.state.phase === "asking";
  const saving = () => props.state.phase === "saving";
  const busy = () => asking() || saving();
  const left = () => Math.max(0, c().retryAt - c().now);
  const waiting = () => left() > 0;
  const keys = () => keysOf(e());
  const main = () => e().settings.filter((f) => f.required);
  const rest = () => e().settings.filter((f) => !f.required);
  const x = () => c().trouble;
  // The sentence under the button: the rate limit with its time left, any other trouble's own, or a refused save.
  const under = () => {
    const tr = x();
    if (busy() || !tr) return c().saveWhy;
    if (tr.waitMs > 0) return rateLimitText(c().rateFirst || t("assistant.set.slow", { provider: who(e()) }), left());
    return tr.under;
  };
  const [removeAsk, setRemoveAsk] = createSignal(false);
  const [removeBusy, setRemoveBusy] = createSignal(false);
  const [removeWhy, setRemoveWhy] = createSignal("");
  const removeNow = async () => {
    if (removeBusy()) return;
    setRemoveBusy(true);
    setRemoveWhy("");
    const why = await c().removePlugin();
    setRemoveBusy(false);
    if (why) return void setRemoveWhy(why);
    // The question closes first, then step 1 opens: the step is never unmade under its open question.
    setRemoveAsk(false);
    flush();
    c().removed();
  };
  // Its Remove gone behind a refusal (a channel runs on the plugin since): Close lands on Connect, not on a neighbour.
  const returnTo = (): HTMLElement | null => (removeBtn?.isConnected ? null : (root?.querySelector<HTMLElement>(".uw-go") ?? null));
  // Refused for good: the list read again behind the refusal says it can no longer be removed. The question then says
  // why, alone, and only closes; refused but still removable (the hub out a moment), it asks again as it was.
  const blocked = () => !!removeWhy() && !c().removable;
  // Under the form on the desktop; on the phone inside it, above the foot bar that holds Connect.
  const removeRow = () => (
    <Show when={c().removable && !busy()}>
      <div class="uw-plugin-rm">
        <Btn
          kind="danger"
          ref={(el) => (removeBtn = el)}
          onClick={() => {
            setRemoveWhy("");
            setRemoveAsk(true);
          }}
        >
          {WORDS.removePlugin}
        </Btn>
      </div>
    </Show>
  );
  // Enter in a field moves to the next one still empty, and connects from the last.
  const enter = (from: HTMLInputElement) => {
    const form = from.closest("form");
    const next = [...(form?.querySelectorAll<HTMLInputElement>(".uw-main .u-input") ?? [])].find((i) => i !== from && !i.value);
    if (next) next.focus();
    else c().connect();
  };
  // `f` read as it is now: the input stays while the catalog's copy of its field is replaced.
  const field = (f: () => FieldSpec, secret: boolean) => (
    <KeyField
      name={f().name}
      label={f().label}
      secret={secret}
      kind={f().kind}
      hint={secret && c().kept.has(f().name) ? WORDS.keepKey : f().hint}
      placeholder={f().placeholder}
      error={c().fields[f().name]}
      value={secret ? undefined : c().values[f().name]}
      options={secret ? null : f().options}
      required={f().required}
      readOnly={busy()}
      onInput={(v) => (secret ? c().dispatch({ t: "typed" }) : c().setValue(f().name, v))}
      register={(el) => c().register(f().name, el)}
      onEnter={enter}
    />
  );
  return (
    <div class="uw-connect" ref={(el) => (root = el)}>
      {/* The fields stay in the page while a line is picked: the keys are read from them when the channel is saved. */}
      <div class="uw-connect-body" hidden={props.state.phase === "line" || (saving() && props.state.savingFrom === "line")}>
        <HowTo entry={e()} />
        <form
          class="uw-form"
          novalidate
          aria-label={t("assistant.set.connectWhat", { service: who(e()) })}
          onSubmit={(ev) => {
            ev.preventDefault();
            c().connect();
          }}
        >
          <Show when={props.state.moving && c().movingFrom}>
            <Note icon="i-swap">{movingNote(e().name, c().movingFrom, who(e())).text}</Note>
          </Show>
          <div class="uw-main">
            <For each={keys()} keyed={(f) => f.name}>
              {(f) => field(() => ({ ...f(), required: f().required && !c().kept.has(f().name) }), true)}
            </For>
            <For each={main()} keyed={(f) => f.name}>
              {(f) => field(f, false)}
            </For>
          </div>
          <Show when={rest().length}>
            <Fold summary={WORDS.moreSettings} open={c().more} onOpenChange={(o) => c().setMore(o)} class="uw-more-f">
              <div class="uw-more">
                <For each={rest()} keyed={(f) => f.name}>
                  {(f) => field(f, false)}
                </For>
              </div>
            </Fold>
          </Show>
          <Show when={phone()}>
            <GoodToKnow entry={e()} />
          </Show>
          <div class="uw-under" role={!busy() && under() ? "alert" : undefined}>
            <Show
              when={!asking()}
              fallback={
                <p class="uw-wait">
                  <Spin label={askingButton(e())} />
                  <span>{WORDS.asking}</span>
                </p>
              }
            >
              <Show when={under()}>
                <p class="uw-fault">
                  <Ic i="i-warn" class="u-ic" />
                  <span>
                    <Show when={waiting()} fallback={under()}>
                      {/* The countdown is for the eye; read out it would speak every second. */}
                      <span aria-hidden="true">{under()}</span>
                      <span class="u-sr">{t("assistant.set.rateWait", { first: c().rateFirst, n: Math.ceil((x()?.waitMs ?? 0) / 1000) })}</span>
                    </Show>
                  </span>
                </p>
              </Show>
            </Show>
          </div>
          <Show when={!busy() && x()?.detail}>
            <Fold summary={WORDS.details} class="uw-said-f">
              <pre class="uw-raw">{x()!.detail}</pre>
            </Fold>
          </Show>
          <Show when={phone()}>{removeRow()}</Show>
          <Show when={props.state.phase !== "line"}>
            <Acts>
              <Btn
                kind="pri"
                class="uw-go"
                aria-busy={busy() ? "true" : undefined}
                aria-disabled={busy() || waiting() ? "true" : undefined}
                onClick={() => !busy() && !waiting() && c().connect()}
              >
                {asking() ? askingButton(e()) : WORDS.connect}
              </Btn>
              <Show when={!busy() && x()?.save}>
                <Btn kind={phone() ? "quiet" : ""} onClick={() => c().saveWithoutChecking()}>
                  {WORDS.saveWithoutChecking}
                </Btn>
              </Show>
              <Show when={!busy() && props.state.moving && c().movingFrom}>
                <Btn kind="quiet" onClick={() => c().keepProvider()}>
                  {movingNote(e().name, c().movingFrom, who(e())).keep}
                </Btn>
              </Show>
              <Show when={!busy() && props.state.changing && !props.state.moving}>
                <Btn kind="quiet" onClick={() => c().dispatch({ t: "keep_as_is" })}>
                  {WORDS.keepAsItIs}
                </Btn>
              </Show>
            </Acts>
          </Show>
        </form>
        <Show when={!phone()}>
          <GoodToKnow entry={e()} />
          {removeRow()}
        </Show>
      </div>
      <Confirm
        open={removeAsk()}
        title={blocked() ? cantRemove(who(e())) : t("assistant.approved.removeAsk", { name: who(e()) })}
        lead={blocked() ? "" : WORDS.removePluginLead}
        ok={blocked() ? "" : WORDS.removePlugin}
        safe={blocked() ? WORDS.close : undefined}
        danger
        busy={removeBusy()}
        why={removeWhy()}
        onOk={() => void removeNow()}
        onCancel={() => !removeBusy() && setRemoveAsk(false)}
        returnTo={returnTo}
      />
      {/* One picker while a line is picked and while it is saved: Continue keeps its focus as it waits (K21). */}
      <Show when={props.state.phase === "line" || (props.state.phase === "saving" && props.state.savingFrom === "line")}>
        <LinePicker entry={e()} state={props.state} checked={c().checked} dispatch={c().dispatch} busy={props.state.phase === "saving"} why={props.state.phase === "saving" ? "" : c().saveWhy} />
      </Show>
    </div>
  );
}
