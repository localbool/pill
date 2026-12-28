// Pre-approve: someone on one line before they write, in the kit's sheet (a
// centred window on the desktop, a sheet from the foot on the phone; R3). The
// line comes first (never every line, and never one that reaches only you,
// where no contact is reached), then a handle that line takes, or a name alone,
// which grants nothing until their first message is confirmed. Then Access with
// the table that compares Read only with Trusted, Where it runs (its heading and
// Manage in Places on one row), Expires and Note, and in the sheet's foot Cancel
// and Pre-approve. Three groups, told apart by a rule above Access and above
// Where it runs, never by a wrapper: the fields stay the form's own children.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { Ic, str } from "../ui";
import { phone } from "../route";
import { Sheet } from "../kit/Sheet";
import { useAs } from "./Assistant";
import { act } from "./data";
import { EXPIRY_OPTIONS, HANDLE_FIELD, accessArg, capsOf, handleRefusal, normalHandle, seedFineTune } from "./logic";
import type { CapKey, CapValue, Caps, Choice } from "./logic";
import { AccessChoice, PLACES_WORDS, WhereItRuns, noHandleWords, placesReady, say } from "./parts";
import { useSelfOnly } from "./Lines";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";

const [open, setOpen] = createSignal(false, { ownedWrite: true });
export function openPreapprove(): void {
  setOpen(true);
}

export function PreapproveDialog(): JSX.Element {
  // The foot only with a channel to pre-approve on: with none, the sheet draws no foot (and no rule above one). One
  // memo, so the Sheet's two reads of `foot` (whether, then what) get the same buttons.
  const foot = createMemo(() => (any() ? <Foot /> : undefined));
  return (
    <Sheet
      open={open()}
      title={t("assistant.preapprove")}
      class="apd"
      onClose={() => setOpen(false)}
      // The handle, never on a phone (its keyboard would cover the form); Close when no channel reaches other people.
      // `any()` is read when the sheet takes the focus, after the form has said whether a channel reaches other people:
      // with none, no handle field is drawn and the focus goes to Close (the Sheet's own `.u-sheet-x`).
      initialFocus={phone() || !any() ? undefined : "input[name=handle]"}
      foot={foot()}
    >
      <Form />
    </Sheet>
  );
}

const [busy, setBusy] = createSignal(false, { ownedWrite: true });
const [can, setCan] = createSignal(true, { ownedWrite: true });
const [any, setAny] = createSignal(true, { ownedWrite: true });

/** Cancel, then Pre-approve, which sends the form; with no channel to pre-approve on there is no foot, and Close alone. */
function Foot(): JSX.Element {
  return (
    <>
      <button type="button" class="btn ghost" onClick={() => setOpen(false)}>
        {t("assistant.w.cancel")}
      </button>
      <button type="submit" form="ap-form" class="btn pri" disabled={busy() || !can()}>
        {t("assistant.preapprove")}
      </button>
    </>
  );
}

/** The form, on the channels that reach other people; with none (only your own, as WhatsApp's), only why, and Close. */
function Form(): JSX.Element {
  const ctx = useAs();
  const selfOnly = useSelfOnly();
  const lines = createMemo(() => ctx.d.channels().map((c) => str(c.name)).filter((n) => !selfOnly(n)));
  createEffect(
    () => lines().length > 0,
    (has) => void setAny(has),
  );
  return (
    <Show
      when={lines().length > 0}
      fallback={
        <div class="apf" data-empty="">
          <p class="aq">{t("assistant.pre.noChannels")}</p>
        </div>
      }
    >
      <Fields lines={lines()} />
    </Show>
  );
}

function Fields(props: { lines: string[] }): JSX.Element {
  const ctx = useAs();
  const lines = () => props.lines;
  const [line, setLine] = createSignal("");
  const chosen = () => (lines().includes(line()) ? line() : lines()[0] || "");
  const kind = () => ctx.handleKind(chosen());
  const field = () => HANDLE_FIELD[kind()];
  const [handle, setHandle] = createSignal("");
  const [name, setName] = createSignal("");
  const [note, setNote] = createSignal("");
  const [tier, setTier] = createSignal<Choice>("read_only");
  const [caps, setCaps] = createSignal<Caps>(capsOf("read_only"));
  const [runs, setRuns] = createSignal<string | null>(null);
  const [expiry, setExpiry] = createSignal("7d");
  // Why it was not sent, or was refused, with the channel it is about: shown only while that channel is the chosen one
  // (the list may drop it, and another be chosen in its place).
  const [refusal, setRefusal] = createSignal<{ on: string; words: string } | null>(null);
  const why = () => (refusal()?.on === chosen() ? refusal()!.words : "");
  // `open` and `busy` outlive this form. Once it is gone (Cancel, Close), a request still out has no form: the
  // next one starts free, and the old answer leaves it alone.
  let gone = false;
  onCleanup(() => {
    gone = true;
    setBusy(false);
  });
  const target = () => runs() ?? ctx.safe();
  // Places loading, failed or none: Pre-approve is off until Where it runs can be answered.
  const placesLoading = () => !ctx.d.workspace();
  createEffect(
    () => placesReady(ctx.groups(), placesLoading()),
    (ok) => void setCan(ok),
  );
  const nameOnly = () => !handle().trim() && !!name().trim();
  const pickTier = (t: Choice) => {
    setCaps(t === "custom" ? seedFineTune(tier(), caps()) : capsOf(t));
    setTier(t);
  };
  const pickLine = (l: string) => {
    setLine(l);
    setRefusal(null);
    // A handle the new channel can't take is cleared, not carried over.
    const h = handle().trim();
    if (h && !normalHandle(ctx.handleKind(l), h)) setHandle("");
  };
  const submit = async () => {
    const h = handle().trim();
    const n = name().trim();
    // The channel as sent, and its name: the list, or the choice, may change while the hub answers.
    const l = chosen();
    const k = kind();
    const on = ctx.label(l);
    const refuse = (words: string) => void setRefusal({ on: l, words });
    if (!l) return refuse(t("assistant.pre.choose"));
    if (!h && !n) return refuse(noHandleWords(k));
    if (h && !normalHandle(k, h)) return refuse(handleRefusal(k));
    if (!target()) return refuse(PLACES_WORDS.unset);
    const ms = EXPIRY_OPTIONS().find((o) => o[0] === expiry())?.[2] ?? null;
    setBusy(true);
    const out = await act("assistant.contact.preapprove", {
      line: l,
      ...(h ? { handle: h } : {}),
      ...(n ? { name_hint: n } : {}),
      ...(note().trim() ? { note: note().trim() } : {}),
      ...(ms ? { expires_at: Date.now() + ms } : {}),
      access: accessArg(tier(), caps()),
      runs_at: target(),
    });
    if (!gone) setBusy(false);
    // Whether the form still holds what was sent: with another channel, handle or name there since, the answer is not
    // about them, so its refusal is not shown beside them and its success does not close the form on them. `gone` is
    // read first: a form taken away has no fields to read.
    const asSent = !gone && chosen() === l && handle().trim() === h && name().trim() === n;
    if (!out.ok) {
      if (asSent) refuse(out.reason);
      return;
    }
    if (asSent) setOpen(false);
    say(t("assistant.pre.done", { who: n || normalHandle(k, h)?.address || h, channel: on }));
  };
  return (
    <form
      class="apf"
      id="ap-form"
      novalidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy()) void submit();
      }}
    >
      <div class="afld" data-f="line">
        <span id="ap-ll">{t("assistant.channel")}</span>
        <SegmentedControl class="aseg" aria-labelledby="ap-ll" value={chosen()} onValueChange={(v: string | null) => v && pickLine(v)}>
          <For each={lines()}>{(l) => <SegmentedControlItem value={l} data-l={ctx.label(l)}><span class="asegl"><bdi>{ctx.label(l)}</bdi></span></SegmentedControlItem>}</For>
        </SegmentedControl>
      </div>
      <div class="atwo">
        <label class="afld" data-f="handle">
          <span>{field().label}</span>
          <input
            class="ainp"
            name="handle"
            // A number, an address or a username is written left to right on any page ("@username", never "username@"),
            // from the field's own start edge (assistant.css).
            dir="ltr"
            type={field().type}
            inputmode={field().inputmode as "text"}
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            placeholder={field().placeholder}
            value={handle()}
            onInput={(e) => (setHandle(e.currentTarget.value), setRefusal(null))}
          />
        </label>
        <label class="afld" data-f="name">
          <span>{t("assistant.w.name")}</span>
          <input class="ainp" name="name" type="text" autocomplete="off" value={name()} onInput={(e) => (setName(e.currentTarget.value), setRefusal(null))} />
        </label>
      </div>
      <Show when={nameOnly()}>
        <div class="asafe" data-f="safe">
          <Ic i="i-shield" class="ic" />
          <span>
            <bdi>{t("assistant.pre.anyone", { name: name().trim() })}</bdi>
          </span>
        </div>
      </Show>
      <div class="afld" data-f="access">
        <span>{t("assistant.pre.access")}</span>
        <AccessChoice name="ap-tier" label={t("assistant.pre.access")} tier={tier()} caps={caps()} who="them" onTier={pickTier} onCap={(k: CapKey, v: CapValue) => void setCaps((c) => ({ ...c, [k]: v }))} />
      </div>
      <div class="afld" data-f="place">
        <WhereItRuns compact name="ap-place" value={target()} groups={ctx.groups()} loading={placesLoading()} onPick={(v) => void setRuns(v)} />
      </div>
      <div class="afld" data-f="expires">
        <span id="ap-el">{t("assistant.pre.expires")}</span>
        <SegmentedControl class="aseg" aria-labelledby="ap-el" value={expiry()} onValueChange={(v: string | null) => v && setExpiry(v)}>
          <For each={EXPIRY_OPTIONS()}>{(o) => <SegmentedControlItem value={o[0]}><bdi>{o[1]}</bdi></SegmentedControlItem>}</For>
        </SegmentedControl>
      </div>
      <label class="afld" data-f="note">
        <span>{t("assistant.note")}</span>
        <input class="ainp" name="note" type="text" autocomplete="off" placeholder={t("assistant.optional")} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
      </label>
      <Show when={why()}>
        <p class="aerr" role="alert">
          <bdi>{why()}</bdi>
        </p>
      </Show>
    </form>
  );
}
