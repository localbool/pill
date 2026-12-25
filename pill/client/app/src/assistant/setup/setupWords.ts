// The channel setup wizard's words, with nothing of a page in them: what each answer of the Channels contract (8.2)
// says to the owner and where the focus goes, the step names, the pairing states, the line picker and Done. Every
// sentence is the wizard's own: the hub's codes (`error_kind`, a pairing `state`) choose one and are never shown, and
// the hub's `reason` stands only where the contract lets it (the first sentence under the button). `X` in a sentence
// is the provider (`via`), else the service. Pure, so the unit tests read it with no page.

import { POLICY_MODES } from "../logic";
import type { UnknownMode } from "../logic";

// ------------------------------------------------------------------ the catalog, as the wizard reads it

/** A key the owner pastes (`auth[]`): only `secret` and `oauth` are fields; `pairing` and `webhook_secret` draw none. */
export interface AuthField {
  name: string;
  kind: string;
  label: string;
  required: boolean;
  hint?: string | null;
  placeholder?: string | null;
  pattern?: string | null;
}

/** A setting (`settings[]`): `options` make it a native select. */
export interface SettingField {
  name: string;
  label: string;
  kind: string;
  required: boolean;
  default?: string | null;
  options?: Array<{ value: string; label: string }> | null;
  hint?: string | null;
  placeholder?: string | null;
  pattern?: string | null;
}

export type PairingMode = "link_or_code" | "code" | "qr" | "first_message" | "none";

/** One entry of `channels.catalog`: a service through one provider. */
export interface Entry {
  id: string;
  name: string;
  via: string | null;
  summary: string | null;
  icon_svg: string | null;
  auth: AuthField[];
  settings: SettingField[];
  setup_steps: Array<{ text: string; copy?: string | null; url?: string | null }>;
  tips: Array<{ title: string; text: string; copy?: string | null }>;
  audience: string;
  line_setting: string | null;
  pairing: { mode: PairingMode; required: boolean; ttl_ms: number | null; hint: string | null };
  setting_up_channels: string[];
  /** Ships with Pill (`channels.catalog` `built_in`); false for a plugin attached by hand. */
  built_in: boolean;
  /** The plugin's version (`channels.catalog` `version`): "" when it says none. */
  version: string;
  /** The channels that run on it now, by name (`channels.catalog` `channels`). */
  channels: string[];
  /** Plugins attached by hand that the catalog folds into this entry (`channels.catalog` `folded_plugins`); none from an older hub. */
  folded_plugins: FoldedPlugin[];
}

/** A plugin attached by hand that duplicates an entry, folded into it: never offered, only listed to be removed. */
export interface FoldedPlugin {
  id: string;
  name: string;
  version: string;
  /** The channels that run on it, by name: one with none can be removed. */
  channels: string[];
}

/** Who answers for an entry in a sentence: its provider ("Linq"), else the service ("Telegram"). */
export const who = (e: Pick<Entry, "name" | "via">) => (e.via || e.name).trim();

/** A channel on an entry in words, as a folded step reads: "iMessage with Linq", "Telegram". */
export const fullName = (e: Pick<Entry, "name" | "via">) => (e.via ? `${e.name} with ${e.via}` : e.name);

/**
 * What replaces a plugin attached by hand, as its row's second line says: "Replaced by built-in iMessage with Linq". One
 * that names no provider, dropped beside providers that do (`beside`, `removableFolded`), is replaced by them: "Replaced
 * by Chat with Acme or Beta".
 */
export function foldedNote(host: Pick<Entry, "name" | "via" | "built_in">, beside: readonly Pick<Entry, "via">[] = []): string {
  const vias = [...new Set(beside.map((e) => (e.via ?? "").trim()).filter(Boolean))];
  return vias.length ? `Replaced by ${host.name} with ${orList(vias)}` : `Replaced by ${host.built_in ? "built-in" : "newer"} ${fullName(host)}`;
}

/**
 * A folded plugin as its Remove and the question name it: with its version ("Chat v1.2.0") when another of `shown`
 * shares its name, so two copies of one plugin read apart; else its name alone.
 */
export function foldedName(plugin: Pick<FoldedPlugin, "id" | "name" | "version">, shown: readonly Pick<FoldedPlugin, "id" | "name">[]): string {
  const same = (s: string) => s.trim().toLowerCase();
  const v = plugin.version.trim().replace(/^v/i, "");
  return v && shown.some((o) => o.id !== plugin.id && same(o.name) === same(plugin.name)) ? `${plugin.name} v${v}` : plugin.name;
}

/** The keys an entry asks to be pasted: `secret` and `oauth`, the only kinds the hub counts as missing. */
export const keysOf = (e: Pick<Entry, "auth">) => e.auth.filter((f) => f.kind === "secret" || f.kind === "oauth");

/** A label inside a sentence: "Bot token" reads "bot token"; "API key" and "Project ID" keep their capitals where they must. */
export function lc(label: string): string {
  const l = label.trim();
  return /^[A-Z][a-z]/.test(l) ? l[0]!.toLowerCase() + l.slice(1) : l;
}

/**
 * A field as a sentence names it: a web address reads "web address" (a label like "Linq's address" does not sit in
 * "this ..."), a label that starts with the service or provider keeps its capital ("Linq plan"), any other is lowered.
 */
export function fieldWords(f: { kind: string; label: string }, names: readonly (string | null | undefined)[] = []): string {
  if (f.kind === "url") return "web address";
  const l = f.label.trim();
  return names.some((n) => !!n && l.startsWith(n)) ? l : lc(l);
}

const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

/** Minutes and seconds left: 598000 reads 9:58, and nothing below 0:00. */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const sec = s % 60;
  return `${Math.floor(s / 60)}:${sec < 10 ? "0" : ""}${sec}`;
}

/** A US number as people write it: +14155550132 reads +1 (415) 555-0132. Any other address stays as it is. */
export function addressWords(address: string | null | undefined): string {
  const a = (address ?? "").trim();
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(a);
  return m ? `+1 (${m[1]}) ${m[2]}-${m[3]}` : a;
}

/** Names as a sentence lists them: "Linq, Photon or Sendblue". */
export function orList(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

// ------------------------------------------------------------------ the frame

export const WORDS = {
  title: "Add a channel",
  cancel: "Cancel",
  finishLater: "Finish later",
  change: "Change",
  loadFailed: "The channels did not load.",
  tryAgain: "Try again",
  copyFailed: "Copying did not work. Select it and copy by hand.",
  pasteRefused: "Pasting needs your permission. Paste with the keyboard instead.",
  // Step 1
  choose: "Choose a channel",
  channelsList: "Channels",
  current: "Current",
  otherChannels: "Other channels",
  // Step 1's custom plugins: one already attached is a channel in the list above, from the catalog.
  customPlugins: "Custom plugins",
  attachPlugin: "Attach a plugin",
  attachPluginSub: "One you built, checked before it is added",
  createPlugin: "Create a plugin with an agent",
  createPluginSub: "An agent builds and checks it with you",
  // Step 2 for a plugin attached by hand that no channel uses yet: it can be removed from here.
  removePlugin: "Remove plugin",
  removePluginLead: "Pill stops loading it. You can attach it again later.",
  // A Remove the hub refused for good (a channel runs on the plugin now): the question only closes.
  close: "Close",
  // Step 1's custom plugins attached by hand that a newer or built-in one replaces: listed, each with Remove.
  foldedList: "Replaced custom plugins",
  remove: "Remove",
  whatYouNeed: "What you need",
  plansAndLimits: "Plans and limits",
  switchNote: "Switching keeps the channel: its name, its contacts and its rule for new senders. Every key and setting is asked again, the number included, and you say hello again.",
  // Step 2
  connect: "Connect",
  beforeYouConnect: "Before you connect",
  goodToKnow: "Good to know",
  moreSettings: "More settings",
  asking: "This can take up to 15 seconds.",
  keepAsItIs: "Keep it as it is",
  saveWithoutChecking: "Save without checking",
  keepKey: "Leave empty to keep the one you pasted.",
  details: "Details",
  continue: "Continue",
  useThisLine: "Use this line",
  changeKeys: "Change keys",
  paste: "Paste",
  clear: "Clear",
  // Step 3
  hello: "Say hello",
  skip: "Skip for now",
  cancelSetup: "Cancel setup",
  newPhraseMade: "New phrase made. The old one no longer works.",
  // Done
  done: "Done",
  addAnother: "Add another channel",
  newSenders: "New senders",
  whoCanWrite: "Who can write",
  onlyYou: "Only you.",
  plan: "Plan",
  notOnPlan: "Not on this plan.",
} as const;

export type StepId = "choose" | "connect" | "hello";
const STEP_NO: Record<StepId, number> = { choose: 1, connect: 2, hello: 3 };

/** A step's heading: "Choose a channel", "Connect Telegram" (plain "Connect" before an entry is picked), "Say hello". */
export function stepHeading(step: StepId, e?: Pick<Entry, "name" | "via"> | null): string {
  if (step === "choose") return WORDS.choose;
  if (step === "connect") return e ? `Connect ${who(e)}` : WORDS.connect;
  return WORDS.hello;
}

/** The step counter: "2 of 3". */
export const stepCounter = (step: StepId) => `${STEP_NO[step]} of 3`;

/** A step's name for a screen reader, by its state: "Step 2 of 3: Connect Telegram", "Step 1 of 3, done: Telegram". */
export function stepLabel(step: StepId, state: "open" | "done" | "not_started", heading: string, result = ""): string {
  const n = `Step ${STEP_NO[step]} of 3`;
  if (state === "done") return `${n}, done: ${result || heading}`;
  if (state === "not_started") return `${n}, not started: ${heading}`;
  return `${n}: ${heading}`;
}

/** "Change" on a folded step, by the name a screen reader reads. */
export const CHANGE_NAME: Record<StepId, string> = { choose: "Change the channel", connect: "Change the keys or the line", hello: "Say hello again" };

/** A Remove refused for good: the question's title, the reason under it. */
export const cantRemove = (name: string) => `Can't remove ${name}`;

/** The two questions that ask first (ruling 19). `channel`: the channel being set up, in words ("iMessage"). */
export function cancelSheet(channel: string) {
  return { title: "Cancel this setup?", text: `The ${channel} channel you started is removed. Nothing is kept.`, keep: "Keep setting up", go: "Remove channel" };
}
export function switchSheet(channel: string, to: string) {
  return { title: `Switch to ${to}?`, text: `The ${channel} channel you started is removed. Nothing is kept.`, keep: `Keep ${channel}`, go: `Switch to ${to}` };
}
/** Leaving with keys typed and not yet checked: they were never kept, so they go. */
export function leaveSheet() {
  return { title: "Leave without connecting?", text: "What you pasted here is not kept.", keep: "Keep setting up", go: "Leave" };
}

// ------------------------------------------------------------------ step 1

/**
 * A service row's second line: for several named providers "Through Linq, Photon or Sendblue", each provider once
 * (case-insensitively, first spelling and hub order kept — a copy attached by hand that a channel runs on is listed
 * beside the one pill.dev ships, under the same provider), else the first non-empty summary among its entries (never
 * a bare "Through" over entries that name no provider).
 */
export function serviceLine(entries: readonly Pick<Entry, "via" | "summary">[]): string {
  const seen = new Set<string>();
  const vias: string[] = [];
  for (const e of entries) {
    const via = (e.via ?? "").trim();
    const key = via.toLowerCase();
    if (!via || seen.has(key)) continue;
    seen.add(key);
    vias.push(via);
  }
  if (entries.length > 1 && vias.length) return `Through ${orList(vias)}`;
  return (entries.find((e) => (e.summary ?? "").trim())?.summary ?? "").trim();
}
/**
 * The services as offered: beside providers that name themselves (iMessage through Linq, Photon, Sendblue), an entry
 * that names no provider and has nothing to say (no summary, plans or limits) is a bare fallback, not one more choice,
 * and drops out. The ones in `keep` stay: the one the channel is on and the one picked in this setup, so a plugin
 * just attached is still there after "Change".
 */
export function offered<S extends { entries: Entry[] }>(services: readonly S[], keep: readonly (string | null | undefined)[] = []): S[] {
  const plans = (e: Entry) => e.settings.some((f) => f.name === "plan" && f.options?.some((o) => o.value !== f.default));
  const bare = (e: Entry) => !e.via?.trim() && !e.summary?.trim() && !e.tips.length && !plans(e) && !keep.includes(e.id);
  return services.map((s) => {
    if (!s.entries.some((e) => e.via?.trim())) return s;
    const kept = s.entries.filter((e) => !bare(e));
    return kept.length === s.entries.length ? s : { ...s, entries: kept };
  });
}
/** The provider panel's heading. */
export const providerHeading = (service: string) => `Choose how ${service} connects`;
/** A provider column's button: "Use Linq" with no channel yet; "Switch to Linq" or "Keep Sendblue" once one exists. */
export function providerButton(e: Pick<Entry, "name" | "via">, channel: { current: boolean } | null): string {
  if (!channel) return `Use ${who(e)}`;
  return channel.current ? `Keep ${who(e)}` : `Switch to ${who(e)}`;
}
/** The note above the fields while a channel moves to another provider. */
export const movingNote = (channel: string, from: string, to: string) => ({ text: `Your ${channel} channel moves from ${from} to ${to} once ${to} accepts the keys.`, keep: `Keep ${from}` });
/** Announced after "Keep". */
export const keptAnnounce = (e: Pick<Entry, "name" | "via">) => `Kept ${fullName(e)}.`;

// ------------------------------------------------------------------ step 2: the client's own checks

/** A required key or setting left empty: "Paste the bot token first.", "Fill in the project ID first." */
export function emptyField(f: { kind: string; label: string }, names: readonly (string | null | undefined)[] = []): string {
  return f.kind === "secret" || f.kind === "oauth" ? `Paste the ${fieldWords(f, names)} first.` : `Fill in the ${fieldWords(f, names)} first.`;
}

/** A value that is not the shape its field declares (`pattern`), said from what the catalog gives. */
export function shapeField(f: { kind: string; label: string; placeholder?: string | null }, names: readonly (string | null | undefined)[] = []): string {
  const words = fieldWords(f, names);
  const what = f.kind === "phone" ? "a phone number" : `${article(words)} ${words}`;
  const like = (f.placeholder ?? "").trim();
  return like ? `This does not look like ${what}. One looks like ${like}` : `This does not look like ${what}.`;
}

/** Whether a value matches a field's `pattern` whole; a pattern that is no regular expression checks nothing. */
export function matches(pattern: string | null | undefined, value: string): boolean {
  if (!pattern) return true;
  try {
    return new RegExp(`^(?:${pattern})$`, "u").test(value);
  } catch {
    return true;
  }
}

/**
 * What the client finds before asking the hub: a required field left empty, a value of the wrong shape. `values`: the
 * typed values by name. `kept`: the keys the hub already holds for this channel, which may stay empty. Field names in
 * the order they are drawn: the keys, then the settings.
 */
export function localTroubles(e: Pick<Entry, "name" | "via" | "auth" | "settings">, values: Readonly<Record<string, string>>, kept: ReadonlySet<string> = new Set()): Record<string, string> {
  const out: Record<string, string> = {};
  const names = [e.name, e.via];
  for (const f of keysOf(e)) {
    const v = (values[f.name] ?? "").trim();
    if (!v && f.required !== false && !kept.has(f.name)) out[f.name] = emptyField(f, names);
    else if (v && !matches(f.pattern, v)) out[f.name] = shapeField(f, names);
  }
  for (const f of e.settings) {
    const v = (values[f.name] ?? "").trim();
    if (!v && f.required) out[f.name] = emptyField(f, names);
    else if (v && !matches(f.pattern, v)) out[f.name] = shapeField(f, names);
  }
  return out;
}

// ------------------------------------------------------------------ step 2: what the hub answered

/** `channel_checked`, as the wizard reads it: only `ok` and `error_kind` decide. */
export interface Checked {
  ok: boolean;
  state?: string;
  error_kind?: string | null;
  reason?: string | null;
  detail?: string | null;
  missing?: string[] | null;
  invalid?: string[] | null;
  conflict?: { kind: string; channel?: string | null } | null;
  retry_after_ms?: number | null;
  account_label?: string | null;
  own_address?: { kind: string; address: string } | null;
  tier?: { label?: string | null; unavailable?: Array<{ feature: string; label?: string | null; reason?: string | null }> | null } | null;
  lines?: AccountLine[] | null;
  chat_url?: string | null;
}

/** The eight troubles the hub names (`CHECK_ERROR_KINDS`). */
export const ERROR_KINDS = ["missing_fields", "auth_failed", "invalid_settings", "conflict_in_use", "rate_limited", "unreachable", "provider_error", "plugin_failed"] as const;

/** The hub's reason for a plugin that cannot check before saving (8.2, step 7). */
const CANNOT_CHECK = /cannot check credentials before saving/i;

/** The hub's reason for an address its plugin's permissions keep it from: Pill blocked it, the provider never saw it. */
const HOST_NOT_ALLOWED = /^Pill blocks .+ for this plugin/i;

/** Where the focus goes after a trouble: a field (`more`: it sits inside "More settings", which opens), else Connect. */
export type Focus = { to: "field"; name: string; more: boolean } | { to: "connect" };

/** A trouble in words: a sentence at each field it is about, one under the button, and where the focus goes. */
export interface Trouble {
  fields: Record<string, string>;
  /** The sentence under the button, or empty. */
  under: string;
  /** "Save without checking" shows beside Connect. */
  save: boolean;
  /** Connect is `aria-disabled` until this many ms have passed (`rate_limited`); 0 when it is not. */
  waitMs: number;
  /** The hub's `detail`, shown only inside "Details". */
  detail: string;
  focus: Focus;
}

/** Joins the first sentence (the hub's `reason` where it may stand) and the wizard's second. */
const two = (first: string, second: string) => {
  const f = first.trim();
  const ended = !f || /[.!?…]$/.test(f) ? f : `${f}.`;
  return [ended, second].filter(Boolean).join(" ");
};

/** "this bot token" or "these keys", as a sentence names the keys. */
const theKeys = (e: Pick<Entry, "name" | "via" | "auth">) => {
  const keys = keysOf(e);
  return keys.length > 1 ? "these keys" : `this ${keys[0] ? fieldWords(keys[0], [e.name, e.via]) : "key"}`;
};

/** The rate limit's sentence with the time left: "X asked to slow down. You can try again in 0:30.", then "You can try again now." */
export function rateLimitText(first: string, msLeft: number): string {
  return two(first, msLeft > 0 ? `You can try again in ${mmss(msLeft)}.` : "You can try again now.");
}

/**
 * What a `channel_checked` that did not pass says, and where. A sentence at a field, the `channel` conflict and the
 * cannot-check sentence are always the wizard's own; the first sentence under the button gives way to the hub's
 * `reason` when it sends one. A kind the client does not know reads "The check did not pass. Try again."
 */
export function checkTrouble(e: Pick<Entry, "name" | "via" | "auth" | "settings" | "line_setting">, a: Checked): Trouble {
  const X = who(e);
  const known = new Set([...keysOf(e).map((f) => f.name), ...e.settings.map((f) => f.name)]);
  const setting = (n: string) => e.settings.find((f) => f.name === n);
  const names = [e.name, e.via];
  const field = (n: string) => keysOf(e).find((f) => f.name === n) ?? setting(n) ?? { kind: "text", label: n };
  const reason = (a.reason ?? "").trim();
  const out: Trouble = { fields: {}, under: "", save: false, waitMs: 0, detail: (a.detail ?? "").trim(), focus: { to: "connect" } };
  const underHub = (fact: string, action: string) => two(reason || fact, action);
  switch (a.error_kind) {
    case "missing_fields": {
      const named = (a.missing ?? []).filter((n) => known.has(n));
      for (const n of named) out.fields[n] = emptyField(field(n), names);
      // A field the form does not know: the hub's reason ("Fill in <labels>.") is the one place that names it.
      if (!named.length) out.under = underHub("Something required is still empty.", "Fill it in, then connect.");
      break;
    }
    case "auth_failed": {
      const keys = keysOf(e);
      const named = (a.invalid ?? []).filter((n) => keys.some((k) => k.name === n));
      const refused = named.length ? keys.filter((k) => named.includes(k.name)) : keys;
      if (refused.length === 1) out.fields[refused[0]!.name] = `${X} refused this ${fieldWords(refused[0]!, names)}. Copy it again, then connect.`;
      else refused.forEach((k, i) => (out.fields[k.name] = i ? "Copy this one again too." : `${X} refused these keys. Copy each one again, then connect.`));
      if (!refused.length) out.under = underHub(`${X} refused the keys.`, "Copy them again, then connect.");
      break;
    }
    case "invalid_settings": {
      const named = (a.invalid ?? []).filter((n) => known.has(n));
      for (const n of named)
        out.fields[n] =
          n === e.line_setting
            ? "This number is not one of the account's lines. Leave it empty to pick from them."
            : field(n).kind === "url" && HOST_NOT_ALLOWED.test(reason)
              ? // Left empty, a setting is the plugin's own default; a required one is never let go empty.
                `Pill blocks this address for ${X}. ${setting(n)?.required ? "Check it, then connect." : "Check it, or leave it empty to use the default."}`
              : `${X} did not accept this ${fieldWords(field(n), names)}. Check it, then connect.`;
      if (!named.length) out.under = underHub(`${X} did not accept these settings.`, "Check each one, then connect.");
      break;
    }
    case "conflict_in_use":
      out.under =
        a.conflict?.kind === "channel" && a.conflict.channel
          ? `Your channel ${a.conflict.channel} already uses this account. Change it there, or connect another account here.`
          : underHub(`Another program is already using ${theKeys(e)}.`, "Stop it there, then try again.");
      break;
    case "rate_limited":
      out.waitMs = Math.max(0, Number(a.retry_after_ms ?? 30_000) || 0);
      out.under = rateLimitText(reason || `${X} asked to slow down.`, out.waitMs);
      break;
    case "unreachable":
      out.under = underHub(`${X} did not answer.`, "Check the connection, then try again.");
      break;
    case "provider_error":
      out.under = underHub(`${X} answered with an error.`, "Try again in a moment.");
      break;
    case "plugin_failed":
      out.save = true;
      // A trouble under the button sends the focus to Connect (8.2), the cannot-check one too.
      if (CANNOT_CHECK.test(reason)) out.under = `${X} cannot check keys before saving. Save them, and Pill checks the channel once it is saved.`;
      // The hub's "it" is the plugin (a host of its own that Pill blocks): named here, where nothing before it does.
      else out.under = two(reason.replace(/^it (?=tried to reach .+, which it may not)/, () => `${X}'s plugin `) || `The part of Pill that talks to ${X} stopped.`, "Try again, or save without checking.");
      break;
    default:
      out.under = underHub("The check did not pass.", "Try again.");
  }
  const first = Object.keys(out.fields)[0];
  if (first) {
    // "More settings" opens when the field is inside it: a setting that is neither required nor the line.
    const s = setting(first);
    out.focus = { to: "field", name: first, more: !!s && !s.required };
  }
  return out;
}

/** The client's own answer when no `channel_checked` arrives in time: it reads as `unreachable`. */
export const noAnswer = (e: Pick<Entry, "name" | "via" | "auth" | "settings" | "line_setting">): Trouble => checkTrouble(e, { ok: false, error_kind: "unreachable" });

/** How long the client waits for a check before it says the provider did not answer: past the hub's 15 s and the plugin's start and stop. */
export const CHECK_WAIT_MS = 25_000;

/** "Asking Linq…" on Connect while `channel.check` is out. */
export const askingButton = (e: Pick<Entry, "name" | "via">) => `Asking ${who(e)}…`;

/** The accepted line above the line picker: "Linq accepted the API Bearer token. Account Harbor Studio, Hobby." */
export function acceptedText(e: Pick<Entry, "name" | "via" | "auth">, a: Checked): string {
  const keys = keysOf(e);
  const what = keys.length > 1 ? "the keys" : `the ${keys[0]?.label ?? "key"}`;
  const account = [(a.account_label ?? "").trim(), (a.tier?.label ?? "").trim()].filter(Boolean).join(", ");
  return `${who(e)} accepted ${what}.${account ? ` Account ${account}.` : ""}`;
}

/** Step 2's folded result: the channel's own address, the kind of line and the account, as far as the answer gives them. */
export function connectedResult(a: Checked, line?: AccountLine | null): string {
  const own = addressWords(line?.address ?? a.own_address?.address);
  const parts = [own, line?.shared ? "shared line" : "", (a.account_label ?? "").trim()].filter(Boolean);
  return parts.length ? parts.join(", ") : "Connected";
}

// ------------------------------------------------------------------ step 2: the line picker

/** One line an account can send from (`AccountLine`). */
export interface AccountLine {
  address: string;
  kind: string;
  label?: string | null;
  shared: boolean;
  status?: string | null;
  in_use_by?: string | null;
}

/** Whether a line can be picked: not in use by another channel, not pending, not suspended. `unknown` can. */
export const pickable = (l: AccountLine) => !l.in_use_by && l.status !== "pending" && l.status !== "suspended";

/** A line row's second line: "Your own line" or "Shared line", then its label. */
export function lineSecond(l: AccountLine): string {
  return [l.shared ? "Shared line" : "Your own line", (l.label ?? "").trim()].filter(Boolean).join(", ");
}

/** Why a line cannot be picked, or that it was not checked yet; empty for a line that is simply there. */
export function lineReason(l: AccountLine, e: Pick<Entry, "name" | "via">): string {
  if (l.in_use_by) return `In use by ${l.in_use_by}`;
  if (l.status === "pending") return `Pending. ${who(e)} has not turned it on yet`;
  if (l.status === "suspended") return `Suspended. Ask ${who(e)} to restore it`;
  if (l.status === "unknown") return "Not checked yet";
  return "";
}

/** The line first picked: the typed one, else the account's own, else the first that can be. */
export function firstLine(lines: readonly AccountLine[], typed?: string | null, own?: string | null): string | null {
  const can = lines.filter(pickable);
  return (can.find((l) => l.address === typed) ?? can.find((l) => l.address === own) ?? can[0])?.address ?? null;
}

/** The picker's fault when no line can be picked; Continue is then disabled. */
export const noLine = (e: Pick<Entry, "name" | "via">) => `No line on this account can be used yet. Free one at ${who(e)}, then check again.`;

/** The picker's heading: the line setting's label, else "Line". */
export const pickerHeading = (e: Pick<Entry, "settings" | "line_setting">) => e.settings.find((f) => f.name === e.line_setting)?.label?.trim() || "Line";

// ------------------------------------------------------------------ step 3: say hello

/** `channel_pairing`'s show. */
export interface PairingShow {
  kind: string;
  value: string;
  code?: string | null;
  to?: string | null;
  expires_at?: number | null;
  ttl_ms?: number | null;
}

/** `channel_paired`. An older hub leaves `state` out: paired when `paired`, else waiting. */
export interface Paired {
  channel: string;
  paired: boolean;
  state?: string | null;
  member_address?: { kind: string; address: string } | null;
  own_address?: { kind: string; address: string } | null;
  label?: string | null;
  reason?: string | null;
  chat_url?: string | null;
}

/** A pairing's state as the client reads it: `paired: true` wins over any state. */
export function pairedState(p: Pick<Paired, "paired" | "state">): string {
  if (p.paired) return "paired";
  return (p.state ?? "").trim() || "waiting";
}

/** While `channel.pair_start` is out: what is being made. Never for `first_message` or `none`, which send none. */
export function startingText(mode: PairingMode, e: Pick<Entry, "name" | "via">): string {
  const what = mode === "link_or_code" ? "Making your link." : mode === "code" ? "Making your phrase." : `Asking ${who(e)}.`;
  return `${what} This can take up to 15 seconds.`;
}

/** The waiting line, with the time the show still holds (none for `first_message`). */
export function waitingText(mode: PairingMode, msLeft: number): string {
  if (mode === "first_message") return "Waiting for your first message.";
  const t = mmss(msLeft);
  if (mode === "link_or_code") return `Waiting for Start. The link works for ${t}.`;
  if (mode === "qr") return `Waiting for the scan. The code works for ${t}.`;
  return `Waiting for your text. The phrase works for ${t}.`;
}

/** How long a show still holds: from `expires_at`, else `ttl_ms` from when it was answered. */
export function showLeft(show: Pick<PairingShow, "expires_at" | "ttl_ms">, answeredAt: number, now: number): number {
  if (typeof show.expires_at === "number") return Math.max(0, show.expires_at - now);
  if (typeof show.ttl_ms === "number") return Math.max(0, answeredAt + show.ttl_ms - now);
  return 0;
}

/** The main button while waiting, where a link exists: Messages for a phrase, else the service's own app. */
export function openButton(e: Pick<Entry, "name">, mode: PairingMode): string {
  if (mode === "code") return "Open Messages";
  return mode === "first_message" ? `Open ${e.name}` : `Open in ${e.name}`;
}

/** The quiet button that makes a new show: "New link", "New phrase", "New code". */
export const newShowButton = (mode: PairingMode) => (mode === "link_or_code" ? "New link" : mode === "qr" ? "New code" : "New phrase");

/** What a stopped pairing says and the one button under it. `telegram`: the bot, not the line, is who it is sent to. */
export function stoppedText(state: string, e: Pick<Entry, "name" | "via">, mode: PairingMode, reason?: string | null): { text: string; button: string } {
  const thing = mode === "link_or_code" ? "link" : mode === "qr" ? "code" : "phrase";
  const r = (reason ?? "").trim();
  switch (state) {
    case "expired":
      return { text: `This ${thing} expired.`, button: newShowButton(mode) };
    case "voided": {
      const to = mode === "link_or_code" ? "the bot" : "the line";
      return { text: two(r || `This ${thing} was used in a group chat, so it stopped working.`, `Make a new one and send it in a chat with only ${to}.`), button: newShowButton(mode) };
    }
    case "cancelled":
      return { text: "Setup was stopped from another screen.", button: "Start again" };
    default:
      // `failed` (never sent by this hub, and every state the client does not know), or a rejected
      // `channel.pair_start` or `channel.pair_finish`: the wizard's own words. The hub's `reason` stands for `voided` only.
      return { text: `${who(e)} could not finish this.`, button: WORDS.tryAgain };
  }
}

/** `channel.pair_start` got no answer in time. */
export const pairNoAnswer = (e: Pick<Entry, "name" | "via">) => ({ text: `${who(e)} did not answer.`, button: WORDS.tryAgain });

/** How long the client waits for `channel.pair_start` before it says the provider did not answer. */
export const PAIR_START_WAIT_MS = 15_000;

/** Step 3's folded result. */
export function helloResult(h: { kind: "paired"; label?: string | null; address?: string | null } | { kind: "skipped" } | { kind: "nothing" }): string {
  if (h.kind === "skipped") return "Skipped for now";
  if (h.kind === "nothing") return "Nothing to do here";
  const said = [(h.label ?? "").trim(), addressWords(h.address)].filter(Boolean).join(", ");
  return said ? `Hello from ${said}` : "Hello received";
}

// ------------------------------------------------------------------ Done

/** Done's heading: "Telegram is connected", by the channel's name. */
export const doneHeading = (channel: string) => `${channel} is connected`;

/** The line under Done's heading: how to write to it. */
export function doneLine(e: Pick<Entry, "audience">, a: { own?: string | null; account?: string | null }): string {
  if (e.audience === "self_only") return "Message your agent and your assistant answers.";
  const own = addressWords(a.own);
  if (own) return `Text ${own} and your assistant answers.`;
  const account = (a.account ?? "").trim();
  return account ? `Message ${account} and your assistant answers.` : "Send a message and your assistant answers.";
}

/** "New senders": the three shipped rules and their words (`assistant/logic.ts`), the default first. */
export const NEW_SENDER_RULES: ReadonlyArray<{ mode: UnknownMode; name: string; sub: string }> = POLICY_MODES;

/** Announced when a rule is picked. */
export function ruleAnnounce(mode: UnknownMode): string {
  const r = NEW_SENDER_RULES.find((p) => p.mode === mode) ?? NEW_SENDER_RULES[0]!;
  return `New senders: ${r.name}. ${r.sub}`;
}

/** Done's "Plan" section from the check's tier: its label, then each feature it lacks and why. Empty with no tier. */
export function planLines(a: Pick<Checked, "tier">): { label: string; missing: Array<{ label: string; reason: string }> } | null {
  const t = a.tier;
  if (!t || !(t.label ?? "").trim()) return null;
  return {
    label: t.label!.trim(),
    missing: (t.unavailable ?? []).map((u) => ({ label: (u.label ?? "").trim() || u.feature, reason: (u.reason ?? "").trim() || WORDS.notOnPlan })),
  };
}

/** The channel list row's trailing word for a channel. */
export function rowState(channel: { setting_up?: boolean | null }, health?: { state?: string | null; error_kind?: string | null } | null): string {
  if (channel.setting_up) return "Finish setting up";
  const s = health?.state ?? "good";
  return s === "good" ? "Connected" : "Needs attention";
}
