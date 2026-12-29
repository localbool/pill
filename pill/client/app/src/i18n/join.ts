// What stands between words set side by side, as the language the app speaks writes it. English parts them with a comma
// or a space; Chinese parts names with `、` and facts with `，`, and sets one sentence straight after another. No words are
// here, so what the first screen brings along may read it. Never for text sent to an agent or read by the hub.

import { localeNow } from "./current";
import { spaced } from "./spacing";

const english = (): boolean => localeNow() === "en";

/** Names of one kind, in a list: `PDF, CSV`, `PDF、CSV`. */
export const joinList = (items: readonly string[]): string => items.join(english() ? ", " : "、");

/** Facts of different kinds, on a line: `Atlas, Until 9:00`, `Atlas，9:00 前`. */
export const joinFacts = (items: readonly string[]): string => items.join(english() ? ", " : "，");

/** A label and what it says, in one string: `Model: Opus`, `模型：Opus`. */
export const labelled = (label: string, said: string): string => `${label}${english() ? ": " : "："}${said}`;

/** Words, and what tells them from others like them, in brackets: `Weekly (Opus)`, `每周（Opus）`. */
export const bracketed = (words: string, inner: string): string => (english() ? `${words} (${inner})` : `${words}（${inner}）`);

/** What stands between two facts, where each is drawn in its own element. */
export const factGap = (): string => (english() ? ", " : "，");

/** The mark that closes `words` said as a sentence, where none does: a full stop, or `。` after a sentence in Chinese. */
export const fullStop = (words: string): string => (english() || !/\p{Script=Han}/u.test(words) ? "." : "。");

/** What stands between one sentence and the next, where each is drawn in its own element. */
export const sentenceGap = (): string => (english() ? " " : "");

/** Sentences, one after another; an empty one is left out. One that ends as English does keeps its space in Chinese too. */
export function joinSentences(...sentences: readonly string[]): string {
  return sentences.reduce((said, next) => (!said || !next ? said + next : said + (english() || /[.!?]$/.test(said) ? " " : "") + next), "");
}

/** What stands between a word and the name beside it, drawn apart: in Chinese a space only against a Latin letter or a digit. */
export const nameGap = (before: string, after: string): string => (english() || spaced(before, after) ? " " : "");

/** A few words that say what was done, and the sentence after them, as one is read out: `Approved Sam. Undo in 10 s.` */
export const noteAfter = (words: string, note: string): string => (english() ? `${words}. ${note}` : `${words.replace(/[。.]$/, "")}。${note}`);
