// A model's maker, and which harnesses a maker's model may run in, as the hub has it (`catalog::model_family`,
// `api::runs_family`): a model of a maker that ships its own harness (Claude, GPT, Gemini, Muse) runs in that harness
// and in a harness of no maker's (OpenCode, Pi, one a member added), never in another maker's. A name a harness gives
// the model always wins; a model of any other family runs anywhere. Pure, so `couldRun` and the unit tests read one
// answer.

import type { Row } from "@pill/sync";
import { CODEX_SECURITY, harnessId } from "../settings/harnessAuth";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The families whose maker ships a harness of its own, and that harness by every id it goes by (`VENDOR_FAMILIES`). */
export const VENDOR_FAMILIES: ReadonlyArray<{ family: string; harnesses: readonly string[] }> = [
  { family: "claude", harnesses: ["claude-code"] },
  { family: "codex", harnesses: ["codex"] },
  { family: "gemini", harnesses: ["antigravity"] },
  { family: "muse", harnesses: ["muse"] },
];

/**
 * A model's maker from its id or name: `claude`, `codex`, `gemini`, `muse`, or null. Its words are read whole wherever
 * they are; a router's `anthropic/` or `openai/` prefix names the family on its own. Held to the same case table as the
 * hub (`crates/proto/src/model_families.json`).
 */
export function modelFamily(id: string): string | null {
  const lower = id.trim().toLowerCase();
  const cut = lower.lastIndexOf("/");
  const bare = cut < 0 ? lower : lower.slice(cut + 1);
  const prefix = cut < 0 ? "" : lower.slice(0, cut);
  const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
  const has = (w: string) => words.includes(w);
  if (has("claude") || ["opus", "sonnet", "haiku", "fable"].some((f) => bare.startsWith(f)) || prefix.endsWith("anthropic")) return "claude";
  if (has("gemini")) return "gemini";
  if (has("muse")) return "muse";
  const oSeries = /^o\d+(?:[^a-z0-9]|$)/.test(bare);
  if (!has("oss") && (has("gpt") || has("chatgpt") || has("codex") || oSeries || prefix.endsWith("openai"))) return "codex";
  return null;
}

/**
 * Whether a harness may run a model of `family` no harness names: a maker's harness runs its own family alone. Codex
 * Security runs OpenAI's alone too, though it is kept out of `VENDOR_FAMILIES`, so a GPT job never lands in it for
 * being GPT (the hub's `runs_family`).
 */
export function runsFamily(harness: string, family: string | null): boolean {
  if (!family) return true;
  const id = harnessId(harness);
  if (id === CODEX_SECURITY) return family === "codex";
  const own = VENDOR_FAMILIES.find((v) => v.harnesses.includes(id));
  return !own || own.family === family;
}

/**
 * Whether a model, by a name or an id, is one Codex Security may never run (the hub's `blocked_for_codex_security`,
 * the owner's anti-ban rule): `antigravity` or `gemini` anywhere in it; the word `agy`, `google` or `gemma` (`gemma3`
 * too), split at anything but a letter or a digit (`agyle-model` and `googly` are other words); or another maker's
 * family than OpenAI's (Claude, Gemini, Muse). Fails closed: nothing offers one under Codex Security.
 */
export function blockedForCodexSecurity(id: string): boolean {
  const lower = id.trim().toLowerCase();
  if (lower.includes("antigravity") || lower.includes("gemini")) return true;
  const googleWord = (w: string) => w === "agy" || w === "google" || /^gemma\d*$/.test(w);
  if (lower.split(/[^a-z0-9]+/).some(googleWord)) return true;
  return !runsFamily(CODEX_SECURITY, modelFamily(lower));
}

/** Why Codex Security can't run a model, in words a member reads (the hub's `codex_security_refusal`); null where it can. */
export function codexSecurityRefusal(model: string): string | null {
  return blockedForCodexSecurity(model) ? "Codex Security runs OpenAI models only. Choose a GPT model." : null;
}

/** A sign-in kept on one machine for its member's own turns: its ids are not read, as the hub reads none of it. */
const ownTurns = (a: Row) => (a.serves as Row | undefined)?.kind === "own_turns";

/**
 * A model row's family, as the hub's `api::family_of` reads it: by its name, a provider's name for it, else the id an
 * account the gateway may use serves it as (or, where that is empty, lists it as).
 */
export function familyOf(model: Row, accounts: readonly Row[]): string | null {
  const name = str(model.name);
  const own = modelFamily(name);
  if (own) return own;
  for (const p of ((model.names as Row | undefined)?.providers as Row[] | undefined) ?? []) {
    const f = modelFamily(str(p.name));
    if (f) return f;
  }
  for (const a of accounts) {
    if (ownTurns(a)) continue;
    const served = ((a.models as Row | undefined) ?? {})[name];
    const listed = (((a.catalog as Row | undefined)?.models as Row | undefined) ?? {})[name] as Row | undefined;
    const id = str(served).trim() || str(listed?.id).trim();
    const f = id ? modelFamily(id) : null;
    if (f) return f;
  }
  return null;
}
