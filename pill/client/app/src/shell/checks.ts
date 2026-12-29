// A Status check said as the member reads it. The hub keys each check by what it is the health of
// (`git_account:gac_01…`, `channel:iMessage`) and words its diagnostic for an agent: the item's key, the state as
// stored (`signed_out`). Here each is named from the rows the screen has (a channel's name, a git account's forge and
// login, a connection's name), never by its id. Pure, so it is tested with no page.

import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import type { Key } from "../i18n/types";
import { plainWords } from "./refusals";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A check's state in a word. */
export const CHECK_WORD = { degraded: "shell.check.degraded", down: "shell.check.down", signed_out: "shell.link.signedOut", failing: "shell.check.failing", bad: "shell.check.bad" } as const satisfies Record<string, Key>;

export const checkWord = (state: unknown): string => t(Object.hasOwn(CHECK_WORD, s(state)) ? CHECK_WORD[s(state) as keyof typeof CHECK_WORD] : "shell.check.bad");

/** A record id (`gac_01…`, `con_…`), a bare ULID or a `kind:key` pair: never shown. */
export const RAW = /\b[a-z]{2,8}_[0-9A-Za-z]{6,}\b|\b[0-9A-HJKMNP-TV-Z]{26}\b|\b[a-z_]+:[^\s]+/;

/** The row kind and key a check is the health of: `{ kind: "git_account", git_account: "gac_…" }`. */
export function checkRef(of: unknown): { kind: string; key: string } {
  const o = (of ?? {}) as Row;
  const kind = s(o.kind);
  return { kind, key: s(o[kind]) };
}

const FORGE: Record<string, string> = { github: "GitHub", gitlab: "GitLab", forgejo: "Forgejo" };
const PROVIDER: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", moonshot: "Moonshot", xai: "xAI", deepseek: "DeepSeek", mistral: "Mistral" };
/** What a check with no name of its own is of, by its kind. */
const KIND = {
  channel: "shell.check.channel",
  git_account: "shell.check.gitAccount",
  connection: "shell.health.connection",
  account: "shell.check.account",
  provider: "shell.check.provider",
  sandbox_provider: "shell.check.provider",
  place: "shell.check.machine",
} as const satisfies Record<string, Key>;

/** A word that may be shown: not empty, no id or key in it. */
const plain = (v: unknown): string => {
  const t = s(v);
  return t && !RAW.test(t) ? t : "";
};

/** A provider's name as said: `Anthropic` of `anthropic`. */
const providerWord = (v: unknown): string => {
  const t = plain(v);
  return t ? (PROVIDER[t.toLowerCase()] ?? t.charAt(0).toUpperCase() + t.slice(1)) : "";
};

/**
 * What a check is the health of, by name: from its row when the screen has it, else from its key when that is
 * already a name (a channel's, a provider's), else a plain word for its kind. Never an id.
 */
export function checkName(of: unknown, row: Row | null | undefined): string {
  const { kind, key } = checkRef(of);
  const r = row ?? {};
  switch (kind) {
    case "channel":
      return plain(r.name) || plain(key) || t(KIND.channel);
    case "git_account": {
      const forge = FORGE[s(r.forge)] ?? plain(r.host);
      const login = plain(r.login);
      return forge && login ? `${forge} (${login})` : forge || login || t(KIND.git_account);
    }
    case "connection":
      return plain(r.name) || t(KIND.connection);
    case "account":
      return plain(r.label) || plain(r.name) || (providerWord(r.provider) ? t("shell.check.accountOf", { provider: providerWord(r.provider) }) : "") || plain(key) || t(KIND.account);
    case "provider":
    case "sandbox_provider":
      return plain(r.label) || plain(r.name) || providerWord(key) || t(KIND[kind]);
    case "place":
      return plain(r.name) || t(KIND.place);
    default:
      return t("shell.check.some");
  }
}

/** The hub's facts of a check as the member reads them: no item key, the state in a word, the reason plain. */
export function checkFacts(facts: Array<[string, string]>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  // Its labels are the hub's own (`Item`, `State`, `Reason`), told by the English and said in the app's language.
  for (const [label, value] of facts) {
    if (label === "Item") continue;
    if (label === "State") out.push([t("shell.fix.state"), checkWord(value)]);
    else if (label === "Reason") {
      const why = plainWords(value, "");
      if (why) out.push([t("shell.check.reason"), why]);
    } else if (value && !RAW.test(value)) out.push([label, value]);
  }
  return out;
}
