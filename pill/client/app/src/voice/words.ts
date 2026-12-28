// What Play reads aloud, as words: markdown as it sounds, cut into pieces
// an engine reads whole, and an ask as a question with its options.

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/voice";

/**
 * Markdown as it should sound: no code, no link targets, no marks; the
 * attachments block and fenced blocks are left out.
 */
export function sayable(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]*?\S)\1/g, "$2")
    .replace(/<[^>]+>/g, " ")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Text cut at sentence ends into pieces of at most `most` characters. */
export function pieces(text: string, most = 220): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const sentences = line.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [];
    let cur = "";
    for (const s of sentences) {
      if ((cur + s).length > most && cur) (out.push(cur.trim()), (cur = ""));
      if (s.length > most) {
        for (let i = 0; i < s.length; i += most) out.push(s.slice(i, i + most).trim());
        continue;
      }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.filter(Boolean);
}

const ended = (said: string): string => t("voice.aloud.ended", { said });

/** An ask as it should be read: its title, then each open part's question and options. */
export function askSpoken(ask: Record<string, unknown> | undefined): string {
  if (!ask) return "";
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const out = [s(ask.title)];
  for (const p of (ask.parts as Record<string, unknown>[] | undefined) ?? []) {
    if (p.answer) continue;
    const spec = (p.spec ?? {}) as Record<string, unknown>;
    for (const k of ["question", "action", "does", "what", "where", "text"]) if (s(spec[k])) out.push(s(spec[k]));
    const options = ((spec.options as Record<string, unknown>[] | undefined) ?? []).map((o) => s(o.label)).filter(Boolean);
    if (!options.length) continue;
    const last = options.at(-1)!;
    out.push(ended(options.length > 1 ? t("voice.aloud.or", { options: options.slice(0, -1).reduce((a, b) => t("voice.aloud.comma", { a, b })), last }) : last));
  }
  return out.filter(Boolean).map((x) => (/[.!?]$/.test(x) || (localeNow() !== "en" && /[。！？]$/.test(x)) ? x : ended(x))).join("\n");
}
