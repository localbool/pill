// The one space between Chinese and Latin words, put in where a placeholder is filled (glossary 6). A catalog holds none
// beside a `{placeholder}`, as a name may be either (`打开“发布检查”`, `打开 report.pdf`): it is known here. Pure.

/** Marks that turn a name's direction and are not seen: looked through, the space standing outside them. */
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const HANZI = /[\p{Script=Han}\u3007]/u;
/** A letter of another script, or a digit. Full-width forms, kana and hangul sit as Chinese does. */
const LATIN = /[\p{L}\p{N}]/u;
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
/** An emoji, as wide as a Chinese character. `©`, `®` and `™` are pictographs too, but drawn as letters. */
const EMOJI = /(?![©®™])\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
/** How many Latin letters' room a text takes, where it cannot be measured: one a letter, two a Chinese character or an emoji. */
export const letters = (text: string): number => [...text].reduce((n, c) => n + (WIDE.test(c) || EMOJI.test(c) ? 2 : 1), 0);
/** The same in ems: 0.54 a Latin letter, 1.08 a Chinese character or an emoji. */
export const ems = (text: string): number => letters(text) * 0.54;
/** As much of a text, from its start, as that many Latin letters have room for. */
export function cutTo(text: string, most: number): string {
  let kept = "";
  let n = 0;
  for (const c of text) if ((n += letters(c)) > most) break;
    else kept += c;
  return kept;
}
const isLatin = (c: string): boolean => LATIN.test(c) && !WIDE.test(c);
const isDigit = (c: string): boolean => c >= "0" && c <= "9";

/** The first characters of a text that are seen, from its start or its end, nearest first. */
function seen(text: string, end: boolean, most = 2): string[] {
  const out: string[] = [];
  // Its edge is enough: a long name is never walked whole.
  const chars = [...(end ? text.slice(-64) : text.slice(0, 64))];
  if (end) chars.reverse();
  for (const c of chars) {
    if (UNSEEN.test(c)) continue;
    out.push(c);
    if (out.length === most) break;
  }
  return out;
}

/**
 * Whether a space goes between two texts set one after the other: Chinese against a Latin letter or a digit, either way
 * round. None in a date: before its 年, 月, 日 or 号 (`2026年`), nor after one that follows a digit (`年12`).
 */
export function spaced(before: string, after: string): boolean {
  const [b, b2] = seen(before, true);
  const [a] = seen(after, false);
  if (b === undefined || a === undefined) return false;
  if (HANZI.test(b)) return isLatin(a) && !(isDigit(a) && /[年月]/.test(b) && b2 !== undefined && isDigit(b2));
  return isLatin(b) && HANZI.test(a) && !(isDigit(b) && /[年月日号號]/.test(a));
}

/** One text after another, with the space Chinese takes between them. */
export const joined = (before: string, after: string): string => (spaced(before, after) ? `${before} ${after}` : before + after);

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * `words` with its `{placeholders}` filled. `chinese`: the space beside each is put in as its value asks for it. One with
 * no value given stays as it is written, so what is missing is seen.
 */
export function filled(words: string, values: Readonly<Record<string, string>>, chinese: boolean): string {
  const set = chinese ? joined : (before: string, after: string) => before + after;
  let out = "";
  let from = 0;
  for (const m of words.matchAll(PLACEHOLDER)) {
    const literal = words.slice(from, m.index);
    // Words of the catalog's own meet a value that came before them, and the next value meets what stands by then. An
    // empty value or none between two is looked through.
    if (literal) out = set(out, literal);
    const value = Object.hasOwn(values, m[1]!) ? values[m[1]!]! : m[0];
    if (value) out = set(out, value);
    from = m.index + m[0].length;
  }
  const rest = words.slice(from);
  return rest ? set(out, rest) : out;
}
