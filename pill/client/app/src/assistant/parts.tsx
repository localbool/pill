// The Assistant's small parts: a person's picture, badges, the one channel row
// (the Assistant's list, a plugin's page, the wizard), Access as one segmented
// control over the table that compares Read only with Trusted (R3), Where it
// runs as one native select of Places, a name renamed in place (R5), the
// Changes list with Undo, the one toast, and the words they say (`words:start`).

import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from "solid-js";
import { isImeComposing } from "../kit/ime";
import type { JSX } from "@solidjs/web";
import { Switch as Toggle } from "@ui-sdk/solid/switch";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import type { Row } from "@pill/sync";
import { Select } from "../Select";
import type { SelectGroup } from "../Select";
import { Ic, str } from "../ui";
import { uid } from "../settings/Form";
import { phone } from "../route";
import { StateWord } from "../kit/Health";
import { currentOf } from "../kit/Row";
import type { Current } from "../kit/Row";
import { channelRowName } from "../settings/channelPlugins";
import type { ChannelState } from "../settings/channelPlugins";
import { changeWords } from "../settings/placesWords";
import { openSystem } from "../settings/state";
import { announce } from "../shell/Announcer";
import { focusRename, holdRestHeight } from "../shell/inlineRename";
import { ACCESS_CHOICES, CAPS_META, HIVE_MIND_OPTIONS, MEMORY_OPTIONS, PRESETS, PRIVATE_STILL_SEES, TIER_ICON, TIER_NAME, WIKI_MODE_OPTIONS, missingTarget, stamp, stillSees } from "./logic";
import type { CapKey, CapValue, Caps, Choice, ContactWikiMode, HiveMind, Memory, Tier, TargetGroup } from "./logic";
import { act } from "./data";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";

/** A person's picture: their initial, a group's people, or a stranger's outline. */
export function Pic(props: { name?: string | null; group?: boolean; icon?: string; size?: "lg" | "xl" }): JSX.Element {
  const letter = () => (props.name ?? "").replace(/[^\p{L}]/gu, "")[0]?.toUpperCase() ?? "";
  return (
    <span class={`apic ${props.size === "xl" ? "apxl" : "aplg"}`} aria-hidden="true">
      <Show when={!props.icon && !props.group && letter()} fallback={<Ic i={props.icon ?? (props.group ? "i-users" : "i-user")} class="ic s" />}>
        {letter()}
      </Show>
    </span>
  );
}

/** A badge: Owner, a tier, Pre-approved, Agent linked, a routine's owner. */
export function Badge(props: { kind: string; icon: string; children: JSX.Element }): JSX.Element {
  return (
    <span class={`atb k-${props.kind}`}>
      <Ic i={props.icon} class="ic" />
      {props.children}
    </span>
  );
}
export const TierBadge = (props: { tier: Tier }) => (
  <Badge kind={props.tier} icon={TIER_ICON[props.tier]}>
    {TIER_NAME[props.tier]}
  </Badge>
);

/**
 * A channel's row (R1, ruling 22), the same in the Assistant's list, on a plugin's page and in the wizard: its plugin's
 * own icon at the row's icon size in one colour, its name, a second line ("With Linq" while it is being set up, then
 * its account, else its own address, else nothing), and at its end one state word, the row's last thing. "Needs
 * attention" alone is in the fault colour, on the word (rulings 37, 46); it and "Finish setting up" take the name's
 * weight. The row is one button with one name: "Telegram, @sams_helper_bot, Connected". Words: `channelState` and
 * `channelSecond` (`settings/channelPlugins`).
 */
export function ChannelRow(props: {
  icon: string;
  name: string;
  second?: string;
  state: ChannelState;
  onOpen: () => void;
  current?: Current;
  /** The list's own key for the row (`line:<name>` in the Assistant), as its focus and its current mark read it. */
  dataId?: string;
  class?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      class={props.class ? `u-row chrow ${props.class}` : "u-row chrow"}
      data-id={props.dataId}
      data-state={props.state.word}
      aria-current={currentOf(props.current)}
      aria-label={channelRowName(props.name, props.second ?? "", props.state.word)}
      onClick={() => props.onOpen()}
    >
      <Ic i={props.icon} class="u-ic" />
      <span class="u-row-t">
        <span class="u-row-n">{props.name}</span>
        <Show when={props.second}>
          <span class="u-row-s">{props.second}</span>
        </Show>
      </span>
      <span class="u-row-e">
        <StateWord word={props.state.word} stands={props.state.stands} fault={props.state.fault} />
      </span>
    </button>
  );
}

/** A change on the hub: true when done, false when refused; nothing for one kept on the screen only. */
export type Commit = Promise<boolean> | boolean | void;

/**
 * A native select, drawn as the boards draw one. Picked with the pointer it changes at once; moved through with the
 * arrow keys it changes when it is left or Enter is pressed. A refused change puts back what the hub has.
 */
export function Sel(props: {
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  label: string;
  onChange: (v: string) => Commit;
  disabled?: boolean;
  id?: string;
  /** Option groups after the options (Where it runs: its three classes). */
  groups?: readonly SelectGroup[];
  /** Shown while no option is the value ("Choose"). */
  placeholder?: string;
  /** A saved value no longer offered, kept as a disabled option so it is still said. */
  missing?: { value: string; name: string };
  /** Something is off until it is chosen: its placeholder is in the fault colour (`Select`'s `fault`, ruling 47). */
  fault?: boolean;
}): JSX.Element {
  let arrowed = false;
  let waiting: string | null = null;
  const send = async (el: HTMLSelectElement, v: string) => {
    waiting = null;
    if (v === props.value) return;
    const ok = await props.onChange(v);
    if (ok === false) el.value = props.value;
  };
  return (
    <Select
      class="asel"
      id={props.id}
      aria-label={props.label}
      value={props.value}
      disabled={props.disabled}
      options={props.options.map(([value, name]) => ({ value, name }))}
      groups={props.groups}
      placeholder={props.placeholder}
      missing={props.missing}
      fault={props.fault}
      onKeyDown={(e) => {
        if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End" || e.key === "PageUp" || e.key === "PageDown") arrowed = true;
        else if (e.key === "Enter" && waiting !== null) void send(e.currentTarget, waiting);
      }}
      onPointerDown={() => (arrowed = false)}
      onChange={(v, el) => {
        if (arrowed) {
          arrowed = false;
          waiting = v;
          return;
        }
        void send(el, v);
      }}
      onBlur={(e) => waiting !== null && void send(e.currentTarget, waiting)}
    />
  );
}

/** Puts a radio group back to `value`: after a refusal, the hub's choice shows, never the refused one. */
function resync(group: Element | null | undefined, value: string | null): void {
  for (const i of group?.querySelectorAll<HTMLInputElement>("input[type=radio]") ?? []) i.checked = i.value === value;
}

/**
 * A radio group whose choice is a change on the hub. A click (or Space) changes it; the arrow keys only move the
 * choice, which Enter, Space or Apply then sends, and Cancel or Escape puts back. A refusal puts back what the hub has.
 */
export function useLive(value: () => string | null, commit: (v: string) => Commit) {
  const [pending, setPending] = createSignal<string | null>(null, { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  let arrowed = false;
  let group: HTMLElement | undefined;
  // What the hub has now settles whatever was waiting on it.
  createEffect(value, () => void setPending(null));
  const run = async (v: string) => {
    if (v === value() || busy()) return void setPending(null);
    setPending(v);
    setBusy(true);
    const ok = await commit(v);
    setBusy(false);
    if (ok === false) {
      setPending(null);
      resync(group, value());
    }
  };
  const cancel = () => {
    setPending(null);
    resync(group, value());
  };
  return {
    /** The choice a radio shows: the one moved to, else the hub's. */
    shown: () => pending() ?? value(),
    /** Moved to with the arrow keys, not sent yet. */
    waiting: () => pending() !== null && pending() !== value() && !busy(),
    busy,
    ref: (el: HTMLElement) => (group = el),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key.startsWith("Arrow")) arrowed = true;
      else {
        arrowed = false;
        if ((e.key === "Enter" || e.key === " ") && pending() !== null && pending() !== value() && !busy()) {
          e.preventDefault();
          void run(pending()!);
        } else if (e.key === "Escape" && pending() !== null) {
          e.preventDefault();
          cancel();
        }
      }
    },
    onPointerDown: () => (arrowed = false),
    pick: (v: string) => {
      if (arrowed) {
        arrowed = false;
        setPending(v);
        return;
      }
      void run(v);
    },
    apply: () => pending() !== null && void run(pending()!),
    cancel,
  };
}
export type Live = ReturnType<typeof useLive>;

/** Apply and Cancel, while a choice moved to with the arrow keys waits to be sent. */
export function Pending(props: { live: Live }): JSX.Element {
  return (
    <Show when={props.live.waiting()}>
      <div class="aacts aapply">
        <button type="button" class="btn pri" onClick={props.live.apply}>
          {t("assistant.parts.apply")}
        </button>
        <button type="button" class="btn ghost" onClick={props.live.cancel}>
          {t("assistant.w.cancel")}
        </button>
      </div>
    </Show>
  );
}

/**
 * A destructive button that acts at once: what it did comes back as a toast with Undo (`say`), so it never asks
 * first. Busy while the hub answers, so a second press sends nothing. `aria-label`: its spoken name when the word alone
 * says too little ("Block Noor" beside "Remove Noor").
 */
export function DoNow(props: { label: string; "aria-label"?: string; onAct: () => Promise<unknown> | void; class?: string }): JSX.Element {
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  return (
    <button
      type="button"
      class={`btn bad ${props.class ?? ""}`}
      aria-label={props["aria-label"]}
      aria-disabled={busy() ? "true" : undefined}
      onClick={async () => {
        if (busy()) return;
        setBusy(true);
        try {
          await props.onAct();
        } finally {
          setBusy(false);
        }
      }}
    >
      {props.label}
    </button>
  );
}

// ------------------------------------------------------------------ words (R3, Assistant 3 and 4)
// Pure: nothing of Solid in them. The unit test reads this block alone, from `words:start` to `words:end`.
// words:start

/** A held attachment's kind in words: "photo", "video", "audio", "file". */
export const partWordOf = (kind: string): string => kind === "image" ? t("assistant.held.photo") : kind === "video" ? t("assistant.held.video") : kind === "audio" ? t("assistant.held.audio") : t("assistant.held.file");
/** The visible line over an attachment from someone not yet approved. */
export const heldWarning = (kind: string): string => t("assistant.held.warning", { kind: partWordOf(kind) });
/** Its button: "Show photo", then "Hide photo". */
export const heldButton = (kind: string, open: boolean): string => t(open ? "assistant.held.hide" : "assistant.held.show", { kind: partWordOf(kind) });

/** The one filled button of a request: it names the choice; under Fine-tune, "Approve". */
export const approveWord = (tier: "read_only" | "trusted" | "custom"): string => (tier === "custom" ? t("assistant.w.approve") : t("assistant.parts.approveAs", { tier: t(tier === "trusted" ? "assistant.tier.trusted" : "assistant.tier.readOnly") }));

/** The comparison's rows: one for each capability, in the order Fine-tune keeps. */
export const CMP_ROWS = (): ReadonlyArray<{ key: "auto_reply" | "public_lookups" | "memory" | "run_tools" | "a2a_enabled" | "wiki" | "hive_mind"; name: string }> => [
  { key: "auto_reply", name: t("assistant.cap.autoReply") },
  { key: "public_lookups", name: t("assistant.cap.lookups") },
  { key: "memory", name: t("assistant.cap.memory") },
  { key: "run_tools", name: t("assistant.cap.tools") },
  { key: "a2a_enabled", name: t("assistant.a2a") },
  { key: "wiki", name: t("assistant.cap.wiki") },
  { key: "hive_mind", name: t("assistant.hiveMind") },
];
export const CMP_CAPTION = (): string => t("assistant.cap.compare");
const MEMORY_WORDS: Readonly<Record<string, string>> = { get off() { return t("assistant.w.off"); }, get read() { return t("assistant.cap.memRead"); }, get store() { return t("assistant.cap.memStore"); }, get read_store() { return t("assistant.cap.memBoth"); } };
/**
 * The contact wiki choices as the comparison says them, beside the presets' other cells: Trusted's "Trusted wikis,
 * edit own" is Fine-tune's "Read trusted, edit own" (`WIKI_MODE_OPTIONS`; this block is read on its own).
 */
const WIKI_WORDS: Readonly<Record<string, string>> = { get off() { return t("assistant.w.off"); }, get own() { return t("assistant.cap.wikiOwn"); }, get all_read_own_write() { return t("assistant.cap.wikiTrusted"); }, get all_read_write() { return t("assistant.cap.wikiAll"); } };
/** The hive mind choices' words, as Fine-tune's `HIVE_MIND_OPTIONS` says them. */
const HIVE_WORDS: Readonly<Record<string, string>> = { get off() { return t("assistant.w.off"); }, get with_owner() { return t("assistant.cap.hiveYou"); }, get trusted_circle() { return t("assistant.cap.hiveCircle"); } };
/** A cell of the comparison: Yes (drawn as a check, read "Yes"), or a word ("No", "Off", "Read and store", "Own wiki"). */
export function cmpCell(key: string, v: unknown): { yes: boolean; text: string } {
  if (key === "memory") return { yes: false, text: MEMORY_WORDS[String(v)] ?? t("assistant.w.off") };
  if (key === "wiki") return { yes: false, text: WIKI_WORDS[String(v)] ?? t("assistant.w.off") };
  if (key === "hive_mind") return { yes: false, text: HIVE_WORDS[String(v)] ?? t("assistant.w.off") };
  return v ? { yes: true, text: t("assistant.w.yes") } : { yes: false, text: t("assistant.w.no") };
}
/** Whether a cell says the preset does not allow it ("No", "Off"): the quiet ones, in the table and the phone's facts. */
export const cmpNone = (cell: { text: string }): boolean => cell.text === t("assistant.w.no") || cell.text === t("assistant.w.off");

/** Where it runs, as it stands: the places loading, failed, none to offer, or ready. */
export type PlacesState = "loading" | "failed" | "none" | "ready";
export function placesState(groups: number, loading?: boolean, failed?: boolean): PlacesState {
  if (failed) return "failed";
  if (loading) return "loading";
  return groups > 0 ? "ready" : "none";
}
export const PLACES_WORDS = {
  get lead() { return t("assistant.where.lead"); },
  get loading() { return t("assistant.where.loading"); },
  get failed() { return t("assistant.where.failed"); },
  get none() { return t("assistant.where.none"); },
  get choose() { return t("assistant.where.choose"); },
  get another() { return t("assistant.where.another"); },
  get add() { return t("assistant.where.add"); },
  get manage() { return t("assistant.where.manage"); },
  get unset() { return t("assistant.where.unset"); },
} as const;

/** A pre-approval's page head: "Pre-approved, 6 d left", "Pre-approved, No expiry". */
export const preapprovedLine = (left: string): string => t("assistant.parts.preapproved", { left: `${left.charAt(0).toLowerCase()}${left.slice(1)}` });
/** An expiry as a button sets it from now: "48 hours from now"; "No expiry" stays. */
export const expiryWord = (label: string, ms: number | null): string => (ms === null ? label : t("assistant.parts.fromNow", { time: label }));
/** Neither a handle nor a name: the refusal names the channel's own handle ("Add a phone number or a name."). */
export function noHandleWords(kind: string): string {
  switch (kind) {
    case "phone":
      return t("assistant.parts.needPhone");
    case "phone_or_apple_id":
      return t("assistant.parts.needApple");
    case "username":
      return t("assistant.parts.needTelegram");
    case "email":
      return t("assistant.parts.needEmail");
    default:
      return t("assistant.parts.needHandle");
  }
}

/** A chat row's name: "Open chat with Mara on Telegram"; the owner's own, "Open your chat on Telegram". */
export const openChatName = (name: string, channel: string, you = false): string => (you ? t("assistant.parts.openYours", { channel }) : t("assistant.parts.openChat", { name, channel }));
export const NO_CHAT = (): string => t("assistant.chat.none");
export const PEOPLE_HINT = (): string => t("assistant.chat.nameHint");

// words:end

// A group's words and its name as drawn have one home, the chat's (`chat/parts.ts`): passed on from here, so Requests,
// Approved and the chat read a group the same way (Review 1, P2-5).
export { GROUP_CHAT, groupLine, memberShown, nameShown, peopleWords, whoIs } from "../chat/parts";

// ------------------------------------------------------------------ access

/**
 * Access (R3): one segmented control, "Read only", "Trusted", "Fine-tune". Under a preset, the comparison: a real table
 * of seven capabilities, a column for each preset, the chosen one grounded and read ", chosen"; the phone has no room
 * for it and shows the chosen preset as seven facts. Under Fine-tune, each capability set by hand, seeded from the
 * preset it came from. A contact's access is the hub's (`live`): a pointer press changes it at once, the arrow keys
 * only move the choice, which Enter or Apply sends and Escape or Cancel puts back; a refused change snaps back.
 * `afterTools`: a row that goes with "Run tools and tasks", under it in Fine-tune's list.
 */
export function AccessChoice(props: { name: string; tier: Choice; caps: Caps; who: string; onTier: (t: Choice) => Commit; onCap: (k: CapKey, v: CapValue) => Commit; disabled?: boolean; live?: boolean; label?: string; afterTools?: JSX.Element }): JSX.Element {
  const live = useLive(
    () => props.tier,
    (v) => props.onTier(v as Choice),
  );
  const shown = () => ((props.live ? live.shown() : props.tier) ?? "read_only") as Choice;
  // Capture: the control changes its value on the same keydown that moves it, so the arrow is known first.
  const keys = (el: HTMLElement) => {
    live.ref(el);
    el.addEventListener("keydown", (e) => props.live && live.onKeyDown(e), true);
  };
  const preset = () => (shown() === "trusted" ? "trusted" : "read_only") as "read_only" | "trusted";
  return (
    <div class="aacc" data-tier={shown()}>
      <div ref={keys} onPointerDown={live.onPointerDown}>
        <SegmentedControl
          class="aseg aacs"
          aria-label={props.label ?? t("assistant.access")}
          value={shown()}
          disabled={props.disabled}
          onValueChange={(v: string | null) => v && v !== shown() && (props.live ? live.pick(v) : void props.onTier(v as Choice))}
        >
          <For each={ACCESS_CHOICES()}>{(c) => <SegmentedControlItem value={c.tier}>{c.name}</SegmentedControlItem>}</For>
        </SegmentedControl>
      </div>
      <Show when={props.live}>
        <Pending live={live} />
      </Show>
      <Switch>
        <Match when={props.tier === "custom"}>
          <ul class="acapl" aria-label={t("assistant.cap.name")}>
            <For each={CAPS_META()}>
              {(m) => (
                <>
                  <li data-cap={m.key}>
                    <span class="acn">
                      <b>{m.name}</b>
                      <Show when={m.sub}>
                        <span class="aq"><bdi>{m.sub}</bdi></span>
                      </Show>
                      {/* Kept private is outbound alone: while they still read others (the hive mind, or other wikis), say so. */}
                      <Show when={m.key === "private_from_contacts" && stillSees(props.caps)}>
                        <span class="aq">{PRIVATE_STILL_SEES()}</span>
                      </Show>
                    </span>
                    <Switch fallback={<Toggle class="u-switch" checked={!!props.caps[m.key]} disabled={props.disabled} aria-label={t("assistant.parts.capFor", { what: m.name, who: props.who })} onCheckedChange={(on: boolean) => void props.onCap(m.key, on)}><i /></Toggle>}>
                      <Match when={m.key === "memory"}>
                        <Sel value={props.caps.memory} options={MEMORY_OPTIONS()} label={t("assistant.parts.memoryFor", { who: props.who })} disabled={props.disabled} onChange={(v) => props.onCap("memory", v as Memory)} />
                      </Match>
                      <Match when={m.key === "wiki"}>
                        <Sel value={props.caps.wiki} options={WIKI_MODE_OPTIONS()} label={t("assistant.parts.wikiFor", { who: props.who })} disabled={props.disabled} onChange={(v) => props.onCap("wiki", v as ContactWikiMode)} />
                      </Match>
                      <Match when={m.key === "hive_mind"}>
                        <HiveMindChoice value={props.caps.hive_mind} who={props.who} disabled={props.disabled} live={props.live} onPick={(v) => props.onCap("hive_mind", v)} />
                      </Match>
                    </Switch>
                  </li>
                  {m.key === "run_tools" ? props.afterTools : null}
                </>
              )}
            </For>
          </ul>
        </Match>
        <Match when={phone()}>
          <dl class="u-facts acmpf" aria-label={t("assistant.cap.allows", { tier: t(shown() === "trusted" ? "assistant.tier.trusted" : "assistant.tier.readOnly") })}>
            <For each={CMP_ROWS()}>
              {(r) => {
                const cell = () => cmpCell(r.key, PRESETS[preset()][r.key]);
                return (
                  <div>
                    <dt>{r.name}</dt>
                    <dd class={{ ayes: !cmpNone(cell()) }}>{cell().text}</dd>
                  </div>
                );
              }}
            </For>
          </dl>
        </Match>
        <Match when={true}>
          <table class="us-table acmt">
            <caption class="u-sr">{CMP_CAPTION()}</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span class="u-sr">{t("assistant.cap.one")}</span>
                </th>
                <For each={["read_only", "trusted"] as const}>
                  {(k) => (
                    <th scope="col" data-on={preset() === k ? "" : undefined}>
                      {k === "trusted" ? t("assistant.tier.trusted") : t("assistant.tier.readOnly")}
                      <Show when={preset() === k}>
                        <span class="u-sr">{t("assistant.parts.chosen")}</span>
                      </Show>
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <For each={CMP_ROWS()}>
                {(r) => (
                  <tr>
                    <th scope="row">{r.name}</th>
                    <For each={["read_only", "trusted"] as const}>
                      {(k) => {
                        const cell = () => cmpCell(r.key, PRESETS[k][r.key]);
                        return (
                          <td data-on={preset() === k ? "" : undefined}>
                            <Show when={cell().yes} fallback={<span class={cmpNone(cell()) ? "ano" : undefined}>{cell().text}</span>}>
                              <Ic i="i-check" class="ic" />
                              <span class="u-sr">{t("assistant.w.yes")}</span>
                            </Show>
                          </td>
                        );
                      }}
                    </For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Match>
      </Switch>
    </div>
  );
}

/**
 * Fine-tune's Hive mind: one segmented control, "Off", "With you", "Trusted circle". On a contact's page (`live`), as
 * Access is: a press changes it at once, the arrow keys only move the choice, which Enter or Apply sends and Escape or
 * Cancel puts back; a refused change snaps back.
 */
function HiveMindChoice(props: { value: HiveMind; who: string; onPick: (v: HiveMind) => Commit; disabled?: boolean; live?: boolean }): JSX.Element {
  const live = useLive(
    () => props.value,
    (v) => props.onPick(v as HiveMind),
  );
  const shown = () => ((props.live ? live.shown() : props.value) ?? "off") as HiveMind;
  const keys = (el: HTMLElement) => {
    live.ref(el);
    el.addEventListener("keydown", (e) => props.live && live.onKeyDown(e), true);
  };
  return (
    <div class="ahm">
      <div ref={keys} onPointerDown={live.onPointerDown}>
        <SegmentedControl
          class="aseg ahms"
          aria-label={t("assistant.parts.hiveFor", { who: props.who })}
          value={shown()}
          disabled={props.disabled}
          onValueChange={(v: string | null) => v && v !== shown() && (props.live ? live.pick(v) : void props.onPick(v as HiveMind))}
        >
          <For each={HIVE_MIND_OPTIONS()}>{([k, name]) => <SegmentedControlItem value={k}>{name}</SegmentedControlItem>}</For>
        </SegmentedControl>
      </div>
      <Show when={props.live}>
        <Pending live={live} />
      </Show>
    </div>
  );
}

/**
 * Where it runs, from Places (R3): its line, then one native select of the places in their three groups ("Sandbox
 * providers", "Isolated VMs on machines", "Machines (direct)"), "Choose" while none is chosen, and "Manage in Places" as a quiet
 * button after it. While the places load the picker is off; a load that failed says so with "Try again"; with none
 * to offer, what to add first. `placesReady` tells the callers when Approve and Pre-approve may act. `compact` (the
 * Pre-approve sheet): the heading and "Manage in Places" share one row, no line under the heading, the picker full width.
 */
export function WhereItRuns(props: { name: string; value: string | null; groups: TargetGroup[]; onPick: (v: string) => Commit; heading?: string; disabled?: boolean; live?: boolean; loading?: boolean; /** The machines and places are not all read yet: a saved place not found, or none to offer, is still loading, never said to be gone. */ unread?: boolean; failed?: boolean; onRetry?: () => void; /** One row of the phone's foot: its name, the picker, and at most one line under it. */ row?: boolean; /** The heading and Manage in Places on one row, the picker full width under them. */ compact?: boolean; /** The places and nodes, to name a saved place Places no longer offers (`live` only). */ places?: readonly Row[]; nodes?: readonly Row[]; /** The hub's own machine, by node id (`machineLabel`). */ localNode?: string | null }): JSX.Element {
  const lost = () => (props.live ? missingTarget(props.value, props.groups, props.places, props.nodes, props.localNode) : undefined);
  const state = () => placesState(props.groups.length, props.loading || (!!props.unread && (!props.groups.length || !!lost())), props.failed);
  const id = `${props.name}-sel`;
  const known = () => !!props.value && props.groups.some((g) => g.items.some((t) => t.value === props.value));
  // A stored place Places no longer offers: where it is changed at once (`live`), kept and said (its node's name, else
  // "No longer available") until another is picked; elsewhere it reads "Choose", never a blank.
  const missing = () => (state() === "ready" ? lost() : undefined);
  const manage = () => (
    <button type="button" class="btn ghost amng" onClick={() => openSystem("Places")}>
      {PLACES_WORDS.manage}
      <Ic i="i-open" class="ic" />
    </button>
  );
  const compact = () => !!props.compact && !props.row;
  return (
    <div class={{ awir: true, awrow: !!props.row, awcmp: compact() }} data-state={state()}>
      <Switch>
        <Match when={props.row}>
          <span class="awrl">{props.heading ?? t("assistant.where.runs")}</span>
        </Match>
        <Match when={compact()}>
          <div class="awir-h">
            <h3 id={`${id}-h`}>{props.heading ?? t("assistant.where.runs")}</h3>
            <Show when={state() !== "none"}>{manage()}</Show>
          </div>
        </Match>
        <Match when={true}>
          <h3 id={`${id}-h`}>{props.heading ?? t("assistant.where.runs")}</h3>
          <p class="aq" id={`${id}-d`}>
            <bdi>{PLACES_WORDS.lead}</bdi>
          </p>
        </Match>
      </Switch>
      <Switch>
        <Match when={state() === "failed"}>
          <p class="aerr" role="alert">
            <Ic i="i-warn" class="ic" />
            <bdi>{PLACES_WORDS.failed}</bdi>
          </p>
          <div class="aacts">
            <button type="button" class="btn" onClick={() => props.onRetry?.()}>
              {t("assistant.w.tryAgain")}
            </button>
          </div>
        </Match>
        <Match when={state() === "none"}>
          <p class="aq"><bdi>{PLACES_WORDS.none}</bdi></p>
          <div class="aacts">{manage()}</div>
        </Match>
        <Match when={true}>
          <div class="awirr">
            <Sel
              id={id}
              value={state() === "loading" || (!known() && !missing()) ? "" : props.value!}
              groups={props.groups.map((g) => ({ label: g.name, options: g.items.map((t) => ({ value: t.value, name: t.full })) }))}
              missing={missing()}
              options={[]}
              placeholder={state() === "loading" ? PLACES_WORDS.loading : PLACES_WORDS.choose}
              label={state() === "loading" ? t("assistant.where.loadingAt", { heading: props.heading ?? t("assistant.where.runs") }) : (props.heading ?? t("assistant.where.runs"))}
              disabled={props.disabled || state() === "loading"}
              onChange={(v) => (v ? props.onPick(v) : false)}
            />
            <Show when={!compact()}>{manage()}</Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}
/** Whether Where it runs can be answered now: the places are read and there is at least one. */
export const placesReady = (groups: readonly TargetGroup[], loading?: boolean, failed?: boolean): boolean => placesState(groups.length, loading, failed) === "ready";

// ------------------------------------------------------------------ naming in place

/**
 * A name renamed in place (R5): at rest the name with a pencil named "Rename" after it; pressed, the name gives its
 * place to a field holding the same words. Enter saves; Escape, or the close button named "Cancel", leaves the name
 * as it was. A refused save keeps the field and its words and says the hub's reason under it. `save` answers the
 * hub's reason, or nothing when it is kept.
 */
export function NameInPlace(props: { shown: string; value: string; save: (text: string) => Promise<string | null | undefined>; field?: string; hold?: string; heading?: boolean; class?: string }): JSX.Element {
  const [editing, setEditing] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  let input: HTMLInputElement | undefined;
  let pencil: HTMLButtonElement | undefined;
  let box: HTMLSpanElement | undefined;
  const wid = uid("arn");
  const open = () => {
    setWhy("");
    // A name on two lines or more keeps its height while its one-line field is open: nothing under the head moves.
    holdRestHeight(box, true);
    setEditing(true);
    queueMicrotask(() => {
      if (!input) return;
      input.value = props.value;
      focusRename(input);
      // A name longer than the field opens on its first words, never its last.
      input.scrollLeft = 0;
    });
  };
  const close = () => {
    setEditing(false);
    holdRestHeight(box, false);
    setWhy("");
    queueMicrotask(() => pencil?.focus());
  };
  const commit = async () => {
    if (!input || busy()) return;
    const text = input.value.trim().replace(/\s+/g, " ");
    if (text === props.value.trim()) return close();
    setBusy(true);
    const no = await props.save(text);
    setBusy(false);
    if (no) return void setWhy(no);
    close();
  };
  return (
    <span ref={(el) => (box = el)} class={props.class ? `arn ${props.class}` : "arn"} data-editing={editing() ? "" : undefined}>
      <Show
        when={editing()}
        fallback={
          <>
            <Show
              when={props.heading}
              fallback={
                <b class="arn-n">
                  <bdi>{props.shown}</bdi>
                </b>
              }
            >
              <h2 tabindex="-1" class="arn-n">
                <bdi>{props.shown}</bdi>
              </h2>
            </Show>
            <button type="button" class="ib arn-b" aria-label={t("assistant.w.rename")} title={t("assistant.w.rename")} ref={(el) => (pencil = el)} onClick={open}>
              <Ic i="i-edit" class="ic" />
            </button>
          </>
        }
      >
        <input
          ref={(el) => (input = el)}
          class="ainp arn-in"
          type="text"
          aria-label={props.field ?? t("assistant.w.name")}
          aria-describedby={why() ? `${wid}-w` : undefined}
          aria-invalid={why() ? "true" : undefined}
          placeholder={props.hold}
          enterkeyhint="done"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          aria-busy={busy() ? "true" : undefined}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Enter") (e.preventDefault(), void commit());
            else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close());
          }}
        />
        <button type="button" class="ib arn-x" aria-label={t("assistant.w.cancel")} title={t("assistant.w.cancel")} onPointerDown={(e) => e.preventDefault()} onClick={close}>
          <Ic i="i-x" class="ic" />
        </button>
        <Show when={why()}>
          <p class="aerr arn-w" id={`${wid}-w`} role="alert">
            {why()}
          </p>
        </Show>
      </Show>
    </span>
  );
}

/** Who made a change, as a person reads it. */
function byWords(by: unknown): string {
  const b = (by ?? {}) as Row;
  if (b.kind === "member") return t("assistant.w.you");
  if (b.kind === "thread") return t("assistant.yourAgent");
  if (b.kind === "routine") return t("assistant.parts.aRoutine");
  return "";
}

/** Changes, newest first, in plain words; each with Undo while it can be undone. The hub's machine reads "Pill hub" (`changeWords`). */
export function Changes(props: { entries: Row[]; nodes: readonly Row[]; localNode: string | null }): JSX.Element {
  const words = createMemo(() => changeWords(props.nodes, props.localNode));
  return (
    <Show when={props.entries.length > 0} fallback={<p class="aq"><bdi>{t("assistant.noneYet")}</bdi></p>}>
      <ul class="aaud">
        <For each={props.entries} keyed={(e) => str(e.id)}>
          {(e) => (
            <li class={{ aundone: !!e().undone_at }}>
              <span class="aw">{words()(str(e().summary))}</span>
              <span class="am">
                <Show when={byWords(e().by)}>
                  <span>{byWords(e().by)}</span>
                </Show>
                <span>{stamp(Number(e().at))}</span>
              </span>
              <Show when={!e().undone_at} fallback={<span class="aq">{t("assistant.undone")}</span>}>
                <Show when={e().undo && !e().undoes}>
                  <button type="button" class="btn" onClick={() => void undo(str(e().id))}>
                    <Ic i="i-undo" class="ic" />
                    {t("assistant.w.undo")}
                  </button>
                </Show>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

// ------------------------------------------------------------------ toast

// What just happened, in the kit's stack (`kit/Toast.tsx`, id `assistant-status`): one card, changed in place, with
// Undo when the change can be undone (⌘Z presses it too). Words alone stay 5 seconds; with Undo, 10. Pointed at or
// focused, it stays until they leave. Only `sayWithUndo` moves the focus to Undo.
import { focusToastAction, toast as kitToast, updateToast as kitUpdateToast } from "../kit/Toast";
import { noteAfter } from "../i18n/join";

const ASSISTANT_TOAST = "assistant-status";
/** The entry an Undo is being sent for: one at a time, so a double press or ⌘Z then a click sends it once. */
let undoing: string | null = null;

const undoAction = (entry: string) => ({ label: t("assistant.w.undo"), keepOpen: true, disabled: undoing === entry, run: () => void undo(entry) });

/**
 * Says what happened, with Undo when the change can be undone, and under it (`note`) what else the change did. A
 * toast's own live region says its title alone, so with a note the page's announcer says both.
 */
export function say(text: string, undoEntry?: string, note?: string): void {
  kitToast({
    id: ASSISTANT_TOAST,
    text,
    subtitle: note,
    silent: !!note,
    duration: undoEntry ? 10_000 : 5000,
    undoShortcut: !!undoEntry,
    // One Undo a change: its result replaces this toast.
    actions: undoEntry ? [undoAction(undoEntry)] : [],
  });
  if (note) announce(noteAfter(text, note));
}
/**
 * After a choice on a request (Approve, Block, Revoke, Not them): the result is said (`role="status"`) with Undo, and
 * Undo takes the focus. With nothing to undo, `fallback` puts the focus where it goes next.
 */
export function sayWithUndo(text: string, undoEntry: string | undefined, fallback: () => void): void {
  say(text, undoEntry);
  if (!undoEntry) return fallback();
  requestAnimationFrame(() => requestAnimationFrame(() => focusToastAction(ASSISTANT_TOAST) || fallback()));
}
export async function undo(entry: string): Promise<void> {
  if (undoing) return;
  undoing = entry;
  // Pressed: the same card, its Undo off while the hub answers, then its result in its place.
  // Its Undo off, but still the toast ⌘Z reaches: a second ⌘Z is spent here, never on an older toast's Undo.
  kitUpdateToast(ASSISTANT_TOAST, { actions: [undoAction(entry)], undoShortcut: true, duration: 10_000 });
  let words = "";
  try {
    const r = await act("assistant.audit.undo", { entry });
    words = r.ok ? t("assistant.undone") : r.reason;
  } catch {
    words = t("assistant.parts.failed");
  } finally {
    undoing = null;
  }
  say(words);
}
