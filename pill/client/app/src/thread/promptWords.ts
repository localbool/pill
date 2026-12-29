// The member's prompts as the Turn Scrubber's landmarks and the pinned prompt read them (`turnScrubberModel.ts`
// `firstWords`): as its bubble does, without what it carries (an ask, a brief, a block, dictation), each chip by its name.
// Pure: what an id is called is handed in.

import { stripAskContext } from "../asks/context";
import { mayCarryAttached, mayCarryDictated, mayCarryInline, readAttached } from "../attach/format";
import { plainLinesOf } from "../attach/userText";
import { withoutCitations } from "../dictation/cite";
import { mayCarryBrief, stripBriefContext } from "./brief";
import { localeNow } from "../i18n/current";
import { withoutSpoken } from "./spoken";

/** A message as this reads it: its words, and who sent it by what way (`mayCarryInline` and its like). */
export type PromptTurn = { key: string; text: string; files?: readonly unknown[] | null } & NonNullable<Parameters<typeof mayCarryInline>[0]>;

/** A thread's prompts, each read once while it stays the same. */
export interface PromptReader {
  /** Its words, its lines kept, and how many files it carries. */
  read: (t: PromptTurn, ask: string | null) => { words: string; files: number };
  clear: () => void;
}

/** `title`: what an id is called now, followed while it may still change; asked only of a message that may carry chips. */
export function createPromptReader(title: (id: string) => string): PromptReader {
  // `asks`: a chip in it is called by what is known of it now, so it is read again each time, never kept as it first was.
  const kept = new Map<string, { text: string; ask: string | null; inline: boolean; locale: string; own: string; words: string; asks: boolean; carried: number }>();
  const wordsOf = (own: string, inline: boolean): { words: string; asks: boolean } => {
    // One that came in on a channel, or from a contact: its sender's words as written, and nothing it names is looked up.
    if (!inline) return { words: own, asks: false };
    let asks = false;
    return { words: plainLinesOf(own, (id) => ((asks = true), title(id))), asks };
  };
  return {
    read(t, ask) {
      const inline = mayCarryInline(t);
      // What a chip or a long paste with no name of its own is called is the app's words: read again in another language.
      const locale = localeNow();
      let got = kept.get(t.key);
      if (!got || got.text !== t.text || got.ask !== ask || got.inline !== inline || got.locale !== locale) {
        // As its bubble reads it: a brief, a block and a dictation signature only where it may carry each (`mayCarryBrief`,
        // `mayCarryAttached`, `mayCarryDictated`); else they are its sender's words, and so its landmark's.
        const asked = ask ? stripAskContext(t.text, ask) : t.text;
        const cut = mayCarryBrief(t) ? stripBriefContext(asked).shown : asked;
        const attached = mayCarryAttached(t) ? readAttached(cut) : null;
        const said = attached?.words ?? cut;
        const own = withoutCitations(mayCarryDictated(t) ? withoutSpoken(said) : said);
        got = { text: t.text, ask, inline, locale, own, ...wordsOf(own, inline), carried: (attached?.attachments.length ?? 0) + (attached?.files.length ?? 0) };
        kept.set(t.key, got);
      } else if (got.asks) got.words = wordsOf(got.own, inline).words;
      return { words: got.words, files: got.carried + (t.files?.length ?? 0) };
    },
    clear: () => kept.clear(),
  };
}
