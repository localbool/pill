// A Status check said as the member reads it. The hub keys each check by what it is the health of
// (`git_account:gac_01…`, `channel:iMessage`) and words its diagnostic for an agent: the item's key, the state as
// stored (`signed_out`). Here each is named from the rows the screen has (a channel's name, a git account's forge and
// login, a connection's name), never by its id. Pure, so it is tested with no page.

import { plainWords } from "./refusals";

type Row = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A check's state in a word. */
export const CHECK_WORD: Record<string, string> = { degraded: "Degraded", down: "Down", signed_out: "Signed out", failing: "Failing", bad: "Not well" };

export const checkWord = (state: unknown): string => CHECK_WORD[s(state)] ?? "Not well";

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
const KIND: Record<string, string> = {
  channel: "A channel",
  git_account: "Git account",
  connection: "Connection",
  account: "Account",
  provider: "Provider",
  sandbox_provider: "Provider",
  place: "A machine",
};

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
      return plain(r.name) || plain(key) || KIND.channel!;
    case "git_account": {
      const forge = FORGE[s(r.forge)] ?? plain(r.host);
      const login = plain(r.login);
      return forge && login ? `${forge} (${login})` : forge || login || KIND.git_account!;
    }
    case "connection":
      return plain(r.name) || KIND.connection!;
    case "account":
      return plain(r.label) || plain(r.name) || (providerWord(r.provider) ? `${providerWord(r.provider)} account` : "") || plain(key) || KIND.account!;
    case "provider":
    case "sandbox_provider":
      return plain(r.label) || plain(r.name) || providerWord(key) || KIND[kind]!;
    case "place":
      return plain(r.name) || KIND.place!;
    default:
      return "A check";
  }
}

/** The hub's facts of a check as the member reads them: no item key, the state in a word, the reason plain. */
export function checkFacts(facts: Array<[string, string]>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [label, value] of facts) {
    if (label === "Item") continue;
    if (label === "State") out.push([label, checkWord(value)]);
    else if (label === "Reason") {
      const why = plainWords(value, "");
      if (why) out.push([label, why]);
    } else if (value && !RAW.test(value)) out.push([label, value]);
  }
  return out;
}
