// The channel setup wizard's words, with nothing of a page in them: what each answer of the Channels contract (8.2)
// says to the owner and where the focus goes, the step names, the pairing states, the line picker and Done. Every
// sentence is the wizard's own: the hub's codes (`error_kind`, a pairing `state`) choose one and are never shown, and
// the hub's `reason` stands only where the contract lets it (the first sentence under the button). `X` in a sentence
// is the provider (`via`), else the service. Pure, so the unit tests read it with no page.

import { POLICY_MODES } from "../logic";
import type { UnknownMode } from "../logic";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";
import { localeNow } from "../../i18n/current";
import { joinFacts, joinSentences } from "../../i18n/join";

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
export const fullName = (e: Pick<Entry, "name" | "via">) => (e.via ? t("assistant.set.with", { service: e.name, provider: e.via }) : e.name);

/**
 * What replaces a plugin attached by hand, as its row's second line says: "Replaced by built-in iMessage with Linq". One
 * that names no provider, dropped beside providers that do (`beside`, `removableFolded`), is replaced by them: "Replaced
 * by Chat with Acme or Beta".
 */
export function foldedNote(host: Pick<Entry, "name" | "via" | "built_in">, beside: readonly Pick<Entry, "via">[] = []): string {
  const vias = [...new Set(beside.map((e) => (e.via ?? "").trim()).filter(Boolean))];
  return vias.length ? t("assistant.set.replacedBy", { service: host.name, providers: orList(vias) }) : t(host.built_in ? "assistant.set.replacedBuiltIn" : "assistant.set.replacedNewer", { channel: fullName(host) });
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
  // Chinese has no small letters to fit it to its sentence: the label stands as it is written.
  if (localeNow() !== "en") return l;
  return /^[A-Z][a-z]/.test(l) ? l[0]!.toLowerCase() + l.slice(1) : l;
}

/**
 * A field as a sentence names it: a web address reads "web address" (a label like "Linq's address" does not sit in
 * "this ..."), a label that starts with the service or provider keeps its capital ("Linq plan"), any other is lowered.
 */
export function fieldWords(f: { kind: string; label: string }, names: readonly (string | null | undefined)[] = []): string {
  if (f.kind === "url") return t("assistant.set.webAddress");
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
  return names.length < 2 ? (names[0] ?? "") : t("assistant.set.or", { first: names.slice(0, -1).join(t("assistant.set.listComma")), last: names[names.length - 1]! });
}

// ------------------------------------------------------------------ the frame

export const WORDS = {
  get title() { return t("assistant.addAChannel"); },
  get cancel() { return t("assistant.w.cancel"); },
  get finishLater() { return t("assistant.set.finishLater"); },
  get change() { return t("assistant.change"); },
  get loadFailed() { return t("assistant.set.loadFailed"); },
  get tryAgain() { return t("assistant.w.tryAgain"); },
  get copyFailed() { return t("assistant.set.copyFailed"); },
  get pasteRefused() { return t("assistant.set.pasteRefused"); },
  // Step 1
  get choose() { return t("assistant.set.choose"); },
  get channelsList() { return t("assistant.channels"); },
  get current() { return t("assistant.approved.current"); },
  get otherChannels() { return t("assistant.set.others"); },
  // Step 1's custom plugins: one already attached is a channel in the list above, from the catalog.
  get customPlugins() { return t("assistant.set.custom"); },
  get attachPlugin() { return t("assistant.attachPlugin"); },
  get attachPluginSub() { return t("assistant.set.attachHow"); },
  get createPlugin() { return t("assistant.createPlugin"); },
  get createPluginSub() { return t("assistant.set.createHow"); },
  // Step 2 for a plugin attached by hand that no channel uses yet: it can be removed from here.
  get removePlugin() { return t("assistant.lines.removePlugin"); },
  get removePluginLead() { return t("assistant.lines.removePluginHow"); },
  // A Remove the hub refused for good (a channel runs on the plugin now): the question only closes.
  get close() { return t("assistant.w.close"); },
  // Step 1's custom plugins attached by hand that a newer or built-in one replaces: listed, each with Remove.
  get foldedList() { return t("assistant.set.replaced"); },
  get remove() { return t("assistant.w.remove"); },
  get whatYouNeed() { return t("assistant.set.need"); },
  get plansAndLimits() { return t("assistant.set.plans"); },
  get switchNote() { return t("assistant.set.switchNote"); },
  // Step 2
  get connect() { return t("assistant.set.connect"); },
  get beforeYouConnect() { return t("assistant.set.before"); },
  get goodToKnow() { return t("assistant.set.goodToKnow"); },
  get moreSettings() { return t("assistant.set.more"); },
  get asking() { return t("assistant.set.asking"); },
  get keepAsItIs() { return t("assistant.set.keepAsIs"); },
  get saveWithoutChecking() { return t("assistant.set.saveUnchecked"); },
  get keepKey() { return t("assistant.set.keepKey"); },
  get details() { return t("assistant.w.details"); },
  get continue() { return t("assistant.w.continue"); },
  get useThisLine() { return t("assistant.set.useLine"); },
  get changeKeys() { return t("assistant.set.changeKeys"); },
  get paste() { return t("assistant.set.paste"); },
  get clear() { return t("assistant.w.clear"); },
  // Step 3
  get hello() { return t("assistant.set.hello"); },
  get skip() { return t("assistant.set.skip"); },
  get cancelSetup() { return t("assistant.set.cancel"); },
  get newPhraseMade() { return t("assistant.set.newPhrase"); },
  // Done
  get done() { return t("assistant.set.done"); },
  get addAnother() { return t("assistant.set.another"); },
  get newSenders() { return t("assistant.newSenders"); },
  get whoCanWrite() { return t("assistant.set.whoWrites"); },
  get onlyYou() { return t("assistant.set.onlyYou"); },
  get plan() { return t("assistant.lines.planName"); },
  get notOnPlan() { return t("assistant.set.notOnPlan"); },
} as const;

export type StepId = "choose" | "connect" | "hello";
const STEP_NO: Record<StepId, number> = { choose: 1, connect: 2, hello: 3 };

/** A step's heading: "Choose a channel", "Connect Telegram" (plain "Connect" before an entry is picked), "Say hello". */
export function stepHeading(step: StepId, e?: Pick<Entry, "name" | "via"> | null): string {
  if (step === "choose") return WORDS.choose;
  if (step === "connect") return e ? t("assistant.set.connectWhat", { service: who(e) }) : WORDS.connect;
  return WORDS.hello;
}

/** The step counter: "2 of 3". */
export const stepCounter = (step: StepId) => t("assistant.set.counter", { n: STEP_NO[step] });

/** A step's name for a screen reader, by its state: "Step 2 of 3: Connect Telegram", "Step 1 of 3, done: Telegram". */
export function stepLabel(step: StepId, state: "open" | "done" | "not_started", heading: string, result = ""): string {
  const n = t("assistant.set.stepOf", { n: STEP_NO[step] });
  if (state === "done") return t("assistant.set.stepDone", { step: n, result: result || heading });
  if (state === "not_started") return t("assistant.set.stepNot", { step: n, heading });
  return t("assistant.set.stepOpen", { step: n, heading });
}

/** "Change" on a folded step, by the name a screen reader reads. */
export const CHANGE_NAME: Record<StepId, string> = { get choose() { return t("assistant.set.changeChannel"); }, get connect() { return t("assistant.set.changeKeysLine"); }, get hello() { return t("assistant.set.helloAgain"); } };

/** A Remove refused for good: the question's title, the reason under it. */
export const cantRemove = (name: string) => t("assistant.set.cantRemove", { name });

/** The two questions that ask first (ruling 19). `channel`: the channel being set up, in words ("iMessage"). */
export function cancelSheet(channel: string) {
  return { title: t("assistant.set.cancelAsk"), text: t("assistant.set.cancelWhat", { channel }), keep: t("assistant.set.keepSetting"), go: t("assistant.lines.removeChannel") };
}
export function switchSheet(channel: string, to: string) {
  return { title: t("assistant.set.switchAsk", { service: to }), text: t("assistant.set.cancelWhat", { channel }), keep: t("assistant.set.keep", { channel }), go: t("assistant.set.switchTo", { service: to }) };
}
/** Leaving with keys typed and not yet checked: they were never kept, so they go. */
export function leaveSheet() {
  return { title: t("assistant.set.leaveAsk"), text: t("assistant.set.leaveWhat"), keep: t("assistant.set.keepSetting"), go: t("assistant.set.leave") };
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
  if (entries.length > 1 && vias.length) return t("assistant.set.through", { providers: orList(vias) });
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
export const providerHeading = (service: string) => t("assistant.set.chooseHow", { service });
/** A provider column's button: "Use Linq" with no channel yet; "Switch to Linq" or "Keep Sendblue" once one exists. */
export function providerButton(e: Pick<Entry, "name" | "via">, channel: { current: boolean } | null): string {
  if (!channel) return t("assistant.set.use", { service: who(e) });
  return channel.current ? t("assistant.set.keep", { channel: who(e) }) : t("assistant.set.switchTo", { service: who(e) });
}
/** The note above the fields while a channel moves to another provider. */
export const movingNote = (channel: string, from: string, to: string) => ({ text: t("assistant.set.moving", { channel, from, to }), keep: t("assistant.set.keep", { channel: from }) });
/** Announced after "Keep". */
export const keptAnnounce = (e: Pick<Entry, "name" | "via">) => t("assistant.set.kept", { channel: fullName(e) });

// ------------------------------------------------------------------ step 2: the client's own checks

/** A required key or setting left empty: "Paste the bot token first.", "Fill in the project ID first." */
export function emptyField(f: { kind: string; label: string }, names: readonly (string | null | undefined)[] = []): string {
  return f.kind === "secret" || f.kind === "oauth" ? t("assistant.set.pasteFirst", { field: fieldWords(f, names) }) : t("assistant.set.fillFirst", { field: fieldWords(f, names) });
}

/** A value that is not the shape its field declares (`pattern`), said from what the catalog gives. */
export function shapeField(f: { kind: string; label: string; placeholder?: string | null }, names: readonly (string | null | undefined)[] = []): string {
  const words = fieldWords(f, names);
  const what = f.kind === "phone" ? t("assistant.kind.aPhone") : localeNow() === "en" ? `${article(words)} ${words}` : words;
  const like = (f.placeholder ?? "").trim();
  return like ? t("assistant.set.notLike", { what, like }) : t("assistant.set.notWhat", { what });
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
  return joinSentences(!f || /[.!?…。？！]$/.test(f) ? f : `${f}${localeNow() === "en" ? "." : "。"}`, second);
};

/** "this bot token" or "these keys", as a sentence names the keys. */
const theKeys = (e: Pick<Entry, "name" | "via" | "auth">) => {
  const keys = keysOf(e);
  return keys.length > 1 ? t("assistant.set.theseKeys") : t("assistant.set.thisKey", { key: keys[0] ? fieldWords(keys[0], [e.name, e.via]) : t("assistant.set.key") });
};

/** The rate limit's sentence with the time left: "X asked to slow down. You can try again in 0:30.", then "You can try again now." */
export function rateLimitText(first: string, msLeft: number): string {
  return two(first, msLeft > 0 ? t("assistant.set.tryIn", { time: mmss(msLeft) }) : t("assistant.set.tryNow"));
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
      if (!named.length) out.under = underHub(t("assistant.set.empty"), t("assistant.set.fillThen"));
      break;
    }
    case "auth_failed": {
      const keys = keysOf(e);
      const named = (a.invalid ?? []).filter((n) => keys.some((k) => k.name === n));
      const refused = named.length ? keys.filter((k) => named.includes(k.name)) : keys;
      if (refused.length === 1) out.fields[refused[0]!.name] = t("assistant.set.refusedOne", { provider: X, field: fieldWords(refused[0]!, names) });
      else refused.forEach((k, i) => (out.fields[k.name] = i ? t("assistant.set.thisToo") : t("assistant.set.refusedMany", { provider: X })));
      if (!refused.length) out.under = underHub(t("assistant.set.refusedKeys", { provider: X }), t("assistant.set.copyAgain"));
      break;
    }
    case "invalid_settings": {
      const named = (a.invalid ?? []).filter((n) => known.has(n));
      for (const n of named)
        out.fields[n] =
          n === e.line_setting
            ? t("assistant.set.notALine")
            : field(n).kind === "url" && HOST_NOT_ALLOWED.test(reason)
              ? // Left empty, a setting is the plugin's own default; a required one is never let go empty.
                t(setting(n)?.required ? "assistant.set.blocksCheck" : "assistant.set.blocksDefault", { provider: X })
              : t("assistant.set.notAccepted", { provider: X, field: fieldWords(field(n), names) });
      if (!named.length) out.under = underHub(t("assistant.set.notAcceptedMany", { provider: X }), t("assistant.set.checkEach"));
      break;
    }
    case "conflict_in_use":
      out.under =
        a.conflict?.kind === "channel" && a.conflict.channel
          ? t("assistant.set.alreadyUses", { channel: a.conflict.channel })
          : underHub(t("assistant.set.anotherUses", { keys: theKeys(e) }), t("assistant.set.stopThere"));
      break;
    case "rate_limited":
      out.waitMs = Math.max(0, Number(a.retry_after_ms ?? 30_000) || 0);
      out.under = rateLimitText(reason || t("assistant.set.slow", { provider: X }), out.waitMs);
      break;
    case "unreachable":
      out.under = underHub(t("assistant.set.noAnswer", { provider: X }), t("assistant.set.checkConnection"));
      break;
    case "provider_error":
      out.under = underHub(t("assistant.set.anError", { provider: X }), t("assistant.set.inAMoment"));
      break;
    case "plugin_failed":
      out.save = true;
      // A trouble under the button sends the focus to Connect (8.2), the cannot-check one too.
      if (CANNOT_CHECK.test(reason)) out.under = t("assistant.set.cannotCheck", { provider: X });
      // The hub's "it" is the plugin (a host of its own that Pill blocks): named here, where nothing before it does.
      else out.under = two(reason.replace(/^it (?=tried to reach .+, which it may not)/, () => `${t("assistant.set.pluginOf", { provider: X })} `) || t("assistant.set.partStopped", { provider: X }), t("assistant.set.orSave"));
      break;
    default:
      out.under = underHub(t("assistant.lines.checkFailed"), t("assistant.set.tryAgainEnd"));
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
export const askingButton = (e: Pick<Entry, "name" | "via">) => t("assistant.set.askingWho", { who: who(e) });

/** The accepted line above the line picker: "Linq accepted the API Bearer token. Account Harbor Studio, Hobby." */
export function acceptedText(e: Pick<Entry, "name" | "via" | "auth">, a: Checked): string {
  const keys = keysOf(e);
  const what = keys.length > 1 ? t("assistant.set.theKeys") : t("assistant.set.theKey", { key: keys[0]?.label ?? t("assistant.set.key") });
  const account = joinFacts([(a.account_label ?? "").trim(), (a.tier?.label ?? "").trim()].filter(Boolean));
  return account ? t("assistant.set.acceptedAs", { who: who(e), what, account }) : t("assistant.set.accepted", { who: who(e), what });
}

/** Step 2's folded result: the channel's own address, the kind of line and the account, as far as the answer gives them. */
export function connectedResult(a: Checked, line?: AccountLine | null): string {
  const own = addressWords(line?.address ?? a.own_address?.address);
  const parts = [own, line?.shared ? t("assistant.set.sharedLine") : "", (a.account_label ?? "").trim()].filter(Boolean);
  return parts.length ? joinFacts(parts) : t("assistant.connected");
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
  return joinFacts([l.shared ? t("assistant.set.sharedLineName") : t("assistant.set.ownLine"), (l.label ?? "").trim()].filter(Boolean));
}

/** Why a line cannot be picked, or that it was not checked yet; empty for a line that is simply there. */
export function lineReason(l: AccountLine, e: Pick<Entry, "name" | "via">): string {
  if (l.in_use_by) return t("assistant.set.usedBy", { channel: l.in_use_by });
  if (l.status === "pending") return t("assistant.set.pending", { who: who(e) });
  if (l.status === "suspended") return t("assistant.set.suspended", { who: who(e) });
  if (l.status === "unknown") return t("assistant.set.notChecked");
  return "";
}

/** The line first picked: the typed one, else the account's own, else the first that can be. */
export function firstLine(lines: readonly AccountLine[], typed?: string | null, own?: string | null): string | null {
  const can = lines.filter(pickable);
  return (can.find((l) => l.address === typed) ?? can.find((l) => l.address === own) ?? can[0])?.address ?? null;
}

/** The picker's fault when no line can be picked; Continue is then disabled. */
export const noLine = (e: Pick<Entry, "name" | "via">) => t("assistant.set.noLine", { who: who(e) });

/** The picker's heading: the line setting's label, else "Line". */
export const pickerHeading = (e: Pick<Entry, "settings" | "line_setting">) => e.settings.find((f) => f.name === e.line_setting)?.label?.trim() || t("assistant.set.line");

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
  return mode === "link_or_code" ? t("assistant.set.makingLink") : mode === "code" ? t("assistant.set.makingPhrase") : t("assistant.set.askingLong", { who: who(e) });
}

/** The waiting line, with the time the show still holds (none for `first_message`). */
export function waitingText(mode: PairingMode, msLeft: number): string {
  if (mode === "first_message") return t("assistant.set.waitFirst");
  const time = mmss(msLeft);
  if (mode === "link_or_code") return t("assistant.set.waitStart", { time });
  if (mode === "qr") return t("assistant.set.waitScan", { time });
  return t("assistant.set.waitText", { time });
}

/** How long a show still holds: from `expires_at`, else `ttl_ms` from when it was answered. */
export function showLeft(show: Pick<PairingShow, "expires_at" | "ttl_ms">, answeredAt: number, now: number): number {
  if (typeof show.expires_at === "number") return Math.max(0, show.expires_at - now);
  if (typeof show.ttl_ms === "number") return Math.max(0, answeredAt + show.ttl_ms - now);
  return 0;
}

/** The main button while waiting, where a link exists: Messages for a phrase, else the service's own app. */
export function openButton(e: Pick<Entry, "name">, mode: PairingMode): string {
  if (mode === "code") return t("assistant.set.openMessages");
  return mode === "first_message" ? t("assistant.openWho", { name: e.name }) : t("assistant.set.openIn", { name: e.name });
}

/** The quiet button that makes a new show: "New link", "New phrase", "New code". */
export const newShowButton = (mode: PairingMode) => (mode === "link_or_code" ? t("assistant.set.newLink") : mode === "qr" ? t("assistant.set.newCode") : t("assistant.set.newPhraseDo"));

/** What a stopped pairing says and the one button under it. `telegram`: the bot, not the line, is who it is sent to. */
export function stoppedText(state: string, e: Pick<Entry, "name" | "via">, mode: PairingMode, reason?: string | null): { text: string; button: string } {
  const thing = t(mode === "link_or_code" ? "assistant.set.thing.link" : mode === "qr" ? "assistant.set.thing.code" : "assistant.set.thing.phrase");
  const r = (reason ?? "").trim();
  switch (state) {
    case "expired":
      return { text: t("assistant.set.expired", { thing }), button: newShowButton(mode) };
    case "voided": {
      const to = mode === "link_or_code" ? t("assistant.set.theBot") : t("assistant.set.theLine");
      return { text: two(r || t("assistant.set.voided", { thing }), t("assistant.set.makeNew", { to })), button: newShowButton(mode) };
    }
    case "cancelled":
      return { text: t("assistant.set.stoppedElsewhere"), button: t("assistant.set.startAgain") };
    default:
      // `failed` (never sent by this hub, and every state the client does not know), or a rejected
      // `channel.pair_start` or `channel.pair_finish`: the wizard's own words. The hub's `reason` stands for `voided` only.
      return { text: t("assistant.set.notFinished", { who: who(e) }), button: WORDS.tryAgain };
  }
}

/** `channel.pair_start` got no answer in time. */
export const pairNoAnswer = (e: Pick<Entry, "name" | "via">) => ({ text: t("assistant.set.noAnswer", { provider: who(e) }), button: WORDS.tryAgain });

/** How long the client waits for `channel.pair_start` before it says the provider did not answer. */
export const PAIR_START_WAIT_MS = 15_000;

/** Step 3's folded result. */
export function helloResult(h: { kind: "paired"; label?: string | null; address?: string | null } | { kind: "skipped" } | { kind: "nothing" }): string {
  if (h.kind === "skipped") return t("assistant.set.skipped");
  if (h.kind === "nothing") return t("assistant.set.nothingToDo");
  const said = joinFacts([(h.label ?? "").trim(), addressWords(h.address)].filter(Boolean));
  return said ? t("assistant.set.helloFrom", { who: said }) : t("assistant.set.helloGot");
}

// ------------------------------------------------------------------ Done

/** Done's heading: "Telegram is connected", by the channel's name. */
export const doneHeading = (channel: string) => t("assistant.set.isConnected", { channel });

/** The line under Done's heading: how to write to it. */
export function doneLine(e: Pick<Entry, "audience">, a: { own?: string | null; account?: string | null }): string {
  if (e.audience === "self_only") return t("assistant.set.writeAgent");
  const own = addressWords(a.own);
  if (own) return t("assistant.set.textOwn", { address: own });
  const account = (a.account ?? "").trim();
  return account ? t("assistant.set.messageOwn", { account }) : t("assistant.set.messageAny");
}

/** "New senders": the three shipped rules and their words (`assistant/logic.ts`), the default first. */
export const NEW_SENDER_RULES = (): ReadonlyArray<{ mode: UnknownMode; name: string; sub: string }> => POLICY_MODES();

/** Announced when a rule is picked. */
export function ruleAnnounce(mode: UnknownMode): string {
  const rules = NEW_SENDER_RULES();
  const r = rules.find((p) => p.mode === mode) ?? rules[0]!;
  return t("assistant.set.rule", { rule: r.name, how: r.sub });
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
  if (channel.setting_up) return t("assistant.set.finishSetting");
  const s = health?.state ?? "good";
  return s === "good" ? t("assistant.connected") : t("assistant.set.attention");
}
