// A card as blocks (`architecture/pill-link-cards/design-v2` §3): what an agent composes, and what each of the six first
// templates becomes. Pure, so the app, a card's pill.link page and the tests read a card the same way. A block that does
// not read is left out, never drawn wrong; the caps are the hub's own (`crates/hub/src/cards/templates.rs`).

import { breakdownModel, compareModel, decimalsOf, listModel, num as loose, points, priceModel, rangeRank, statModel, timelineModel } from "../chat/cards";
import type { Row } from "../chat/cards";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";
import { decimalsFor, isDecimals, ledBy, signOf } from "./num";
import type { Num } from "./num";

export * from "./num";

export type Pt = readonly [at: number, v: number];
/** Which way is good news: a price up, a weight down, or neither (then a change is told in ink, never in green or red). */
export type Good = "up" | "down" | "none";
export type Tone = "up" | "down" | "";
/** A slot of the data palette, or the quiet one ("Other"). Named, so a card's colours hold in both modes. */
export type Hue = "blue" | "teal" | "violet" | "lime" | "pink" | "green" | "quiet";
export const HUES: readonly Hue[] = ["blue", "teal", "violet", "lime", "pink", "green"];

export interface Range {
  name: string;
  pts: Pt[];
  /** What the change is measured from: the close before the range, else its first point. */
  from: number;
}
/** A part of a whole. "Other" is what is past the palette, in one: `parts` names what it is made of. */
export interface Part {
  label: string;
  value: number;
  share: number;
  hue: Hue;
  parts: Array<{ label: string; value: number; share: number }>;
}
export type Block =
  | { type: "trend"; num: Num; good: Good; kind: "line" | "bars"; ranges: Range[]; on: number; goal: { value: number; label: string } | null; note: string; /** Where the figure stands between the range's lowest and highest. */ span: boolean; /** Its figure as the card wrote it in words ("1.2M", "004512"), "" for a number: `num` is then its line's last point, said only under a hand. */ words: string; /** Its decimals are those its card asked for. */ asked: boolean; /** Its change as the card says it, a percentage or words ("" for none); null: worked out from the range. */ change: number | string | null }
  | { type: "metrics"; items: Array<{ label: string; num: Num; delta: number | null; good: Good; pts: number[] }> }
  | { type: "facts"; items: Array<{ label: string; value: string; note: string; tone: Tone }> }
  | { type: "options"; fields: string[]; by: string; best: number | null; bestLabel: string; options: Array<{ name: string; values: Record<string, string>; note: string }> }
  | { type: "parts"; kind: "ring" | "bar"; total: Num; label: string; items: Part[] }
  | { type: "steps"; now: number; steps: Array<{ when: string; text: string; note: string; state: "done" | "now" | "" }> }
  | { type: "items"; check: boolean; items: Array<{ text: string; note: string; value: string; done: boolean }> }
  | { type: "route"; from: Stop; to: Stop; done: number; via: string }
  | { type: "choice"; action: string; options: Array<{ id: string; label: string; votes: number; note: string }>; picked: string }
  | { type: "text"; text: string }
  /** The card's one reading, in the agent's own words. Drawn from a first template's data; never read from a block. */
  | { type: "say"; text: string; big: boolean };
export interface Stop {
  code: string;
  name: string;
  time: string;
  note: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const good = (v: unknown, or: Good): Good => (v === "up" || v === "down" || v === "none" ? v : or);

const numOf = (o: Record<string, unknown>, rest: readonly number[] = []): Num | null => {
  const value = num(o.value);
  return value === null ? null : { value, currency: str(o.currency), unit: str(o.unit), decimals: decimalsFor(value, rest, num(o.decimals), str(o.currency)) };
};

/** Words that start with a number, and what follows it. */
const LEADS = /^([-\u2212]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,8}))?)(.*)$/su;
/** A letter then a letter, or a digit then a digit: one word or number still. Not where either is a Han one, a kana, a
 *  Hangul or a Thai one: those put no space before a unit, nor after a scale ("1.2万km", "1.2ล้านคน"). */
const WITHIN = /^(?!.*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}])(?:[\p{L}\p{M}]\p{L}|\p{Nd}\p{Nd})$/u;
/** Whether words end with a unit, whole: "1.2M people" with "people", "$42/h" with "/h", never "5 km" with "m". */
const endsIn = (words: string, unit: string): boolean =>
  words.endsWith(unit) && !WITHIN.test(`${[...words.slice(0, words.length - unit.length)].at(-1) ?? ""}${[...unit][0] ?? ""}`);
/** A figure its card gave in words, exactly so, with its currency (its sign before a digit alone) and its unit, each
 *  unless the words say it themselves ("5€", "AED 1.2M", "42 kg", "1.2M people"). */
export const worded = (n: Num, words: string): { code: string; text: string; unit: string } => {
  const { sign, code } = signOf(n.currency);
  return { code: words.includes(code) ? "" : code, text: sign && !words.includes(sign) ? words.replace(/^[-\u2212]?(?=\d)/, (minus) => `${minus && "\u2212"}${sign}`) : words, unit: endsIn(words, n.unit) ? "" : n.unit };
};
export const wordedSaid = (n: Num, words: string): string => {
  const w = worded(n, words);
  return `${w.code ? `${w.code} ` : ""}${w.text}${w.unit ? (w.unit === "%" ? "%" : ` ${w.unit}`) : ""}`;
};
/** A range's low or high: with its card's decimals, but one under 1 with as many as it needs (`$0.0061`, never `$0.01`),
 *  unless the card asked for a number of them. */
export const reach = (n: Num, v: number, asked: boolean): Num => (asked || Math.abs(v) >= 1 ? n : { ...n, decimals: Math.max(n.decimals, decimalsFor(v, [], null, n.currency)) });
/** The same figure where its code and its unit are already said beside it: a currency's sign alone stays. */
export const bareOf = (n: Num): Num => ({ ...n, currency: signOf(n.currency).sign ? n.currency : "", unit: "" });
export const toneOf = (diff: number, g: Good): Tone => (g === "none" || diff === 0 ? "" : diff > 0 === (g === "up") ? "up" : "down");

/** Each value's part of them all, in hundredths: worked out against the largest, so no sum of theirs runs over. */
function shares(values: readonly number[]): number[] {
  const top = Math.max(0, ...values) || 1;
  const sum = values.reduce((a, v) => a + v / top, 0) || 1;
  return values.map((v) => (100 * (v / top)) / sum);
}

/** A ring of three has its last beside its first: blue, teal and violet would put violet by blue. */
const THREE: readonly Hue[] = ["blue", "lime", "pink"];
/** A part that is just that, in English or as the app says it: never two of them. */
const isOther = (label: string): boolean => /^others?$/i.test(label.trim()) || label.trim() === t("assistant.card.other");
/**
 * The parts as drawn: the largest six, each a colour by its place (neighbours alone are told apart by everyone, so a
 * colour is never kept by a part that moves), then the rest as one quiet "Other", always last. One alone past the six
 * keeps its own name.
 */
function partsOf(all: ReadonlyArray<{ label: string; value: number }>): Part[] {
  const of = shares(all.map((i) => i.value));
  const each = all.map((i, k) => ({ label: i.label, value: i.value, share: of[k]! }));
  const own = each.filter((i) => !isOther(i.label));
  const most = new Set([...own].sort((a, b) => b.value - a.value).slice(0, HUES.length));
  const kept = own.filter((i) => most.has(i));
  const rest = [...own.filter((i) => !most.has(i)), ...each.filter((i) => isOther(i.label))];
  const slots = kept.length === 3 && !rest.length ? THREE : HUES;
  const drawn: Part[] = kept.map((i, k) => ({ ...i, hue: slots[k]!, parts: [] }));
  if (rest.length === 1) drawn.push({ ...rest[0]!, hue: "quiet", parts: [] });
  if (rest.length > 1) drawn.push({ label: t("assistant.card.other"), value: rest.reduce((a, i) => a + i.value, 0), share: rest.reduce((a, i) => a + i.share, 0), hue: "quiet", parts: rest });
  return drawn;
}
/** A share in words: never "0%" of something, nor "100%" of what is not the whole. */
export const shareWords = (s: number): string => (s > 0 && s < 1 ? "<1%" : s > 99 && s < 100 ? ">99%" : `${Math.round(s)}%`);

const factsOf = (rows: Row[]): Block[] => (rows.length ? [{ type: "facts", items: rows.map((r) => ({ label: r.label, value: r.value, note: r.note, tone: r.tone })) }] : []);
const textOf = (t: string): Block[] => (t.trim() ? [{ type: "text", text: t.trim() }] : []);
/** Whether words are few enough to be set as a figure: a timeline's headline, a stat's own words. */
export const isShort = (t: string): boolean => [...t].length <= 12;
const sayOf = (t: string, figure = false): Block[] => (t.trim() ? [{ type: "say", text: t.trim(), big: figure && isShort(t.trim()) }] : []);
/** A figure's words that are a plain number: the decimals they are written with, which its line's points then keep. */
const PLACES = /^-?[\d,]+\.(\d{1,8})$/;
/** What a scale is written with: "100+" and "5." have none. */
const MARK = /[\p{L}\p{Sc}%\u00b0]/u;
/** "3rd" is a place, not a size: its ending is that number's alone. */
const ORDINAL = /^(?:st|nd|rd|th)$/i;
/** Scales in Latin and Cyrillic letters: a letter or two, an abbreviation, or a word. */
const ABBREVIATED = "mln|bln|trn|tln|tsd|mio|mrd|bio|mds|mld|тыс|млн|млрд|трлн|bn|mn|mm|tn|cr";
const SCALES = new Set(
  (
    `${ABBREVIATED}|k|m|b|t|l|lac|lacs|` +
    "thousand|thousands|million|millions|billion|billions|trillion|trillions|mil|bil|tril|lakh|lakhs|crore|crores|" +
    "tausend|millionen|milliarde|milliarden|billionen|duizend|miljoen|miljard|biljoen|" +
    "mille|milliard|milliards|millón|millones|billón|billones|milhão|milhões|bilhão|bilhões|trilhão|trilhões|" +
    "mila|milione|milioni|miliardo|miliardi"
  ).split("|"),
);
/** The ones a "." may end ("1.2 Mio. Euro"): after another it ends a sentence. */
const DOTTED = new Set(ABBREVIATED.split("|"));
/**
 * One that may be a scale, after its space: "%", a whole word, or a Han, Hangul or Thai scale, which its counter follows
 * with no space ("1.2万人"). Not one that begins another word: a kilogram ("千克"), a piece ("조각"), comics ("만화"), a
 * breed ("พันธุ์"). Read in one pass, but for a run of Thai scales with no "ล้าน" to end it, which each of them reads
 * again: two milliseconds or so at the most words the hub keeps.
 */
const TOKEN =
  /\s*(?:([\p{Script=Latin}\p{Script=Cyrillic}\p{M}]+)|%|[十百千]*[万萬億亿]+|[千兆](?![千兆克米瓦卡赫焦帕伏]|字[节節])|[십백천]*[만억]+(?![만억화두남])|(?:[십백천]*조+|천)(?=[명원개건회대번권표달유엔위톤인여]|(?!\p{Script=Hangul}))|(?:สิบ|ร้อย|พัน|หมื่น|แสน)*(?:ล้าน)+|พัน(?!ธ)|หมื่น|แสน)/uy;
/** What makes a scale's letters part of something else: "m²", "T-shirts", "K-12", "M&Ms". A digit is, where it touches them. */
const JOINED = /[\p{M}\p{No}\p{Nd}]|[-\u2010-\u2013'\u2019&.][\p{L}\p{Nd}]/uy;
/** And an "m": "5 m/s", "3 m 20 s". */
const METRES = /^(?:\/s|\s*\p{Nd})/u;
/** The scale that stands at `from`, without its space, and where it ends; null for none. */
function tokenAt(tail: string, from: number): { text: string; end: number } | null {
  TOKEN.lastIndex = from;
  const [all, word] = TOKEN.exec(tail) ?? [];
  if (all === undefined || (word && !SCALES.has(word.toLowerCase()))) return null;
  const end = from + all.length + (word && DOTTED.has(word.toLowerCase()) && tail[from + all.length] === "." ? 1 : 0);
  JOINED.lastIndex = end;
  return JOINED.test(tail) || (word === "m" && METRES.test(tail.slice(end))) ? null : { text: all.trim(), end };
}
/** The scale that words after a number start with, as written with its space, whatever follows it: " million" of
 *  " million users", all of " lakh crore". Up to the unit said beside the figure, where that is one ("t", "million"). */
function scaleAt(tail: string, unit: string): string {
  const own = tokenAt(unit, 0)?.text;
  let end = 0;
  for (let next = tokenAt(tail, 0); next && next.text !== own; next = tokenAt(tail, end)) end = next.end;
  return tail.slice(0, end).replace(/(\s)\s+/gu, "$1");
}
/** What words may call a currency: "US$" before the "$" it ends with. */
const namesOf = (currency: string): string[] => [currency === "USD" ? "US$" : "", signOf(currency).sign, currency].filter(Boolean);
/** Words less what they end with, and less a "+", which is that number's alone. */
const less = (words: string, end = ""): string => words.slice(0, words.length - end.length).trimEnd().replace(/\+$/, "").trimEnd();
/**
 * The scale a figure's words are written in ("1.2M": "M", to one decimal), where its line's points are in it too: the
 * words start with the last point's own number, and a scale is the first thing after it, whatever follows ("1.2 million
 * users", "1.2M EUR"). Up to three characters with no digit are one whole ("42 kg", "1.2M/h"), but for a currency's name
 * where the card says its own ("1.2M€" in dollars). What is said beside each point already is no part of it: their unit at
 * the end, their currency at either ("$1.2M", "1.2M AED"). Else null, and the points are said as sent.
 */
export function scaleIn(words: string, last: number | undefined, unit = "", currency = ""): { scale: string; decimals: number } | null {
  const names = namesOf(currency);
  const whole = [words, less(words)].find((w) => unit && endsIn(w, unit));
  const paid = whole === undefined ? less(words) : less(whole, unit);
  const figure = less(paid, names.find((n) => paid.endsWith(n)));
  const led = [unit, ...names].find((b) => b && figure.replace(/^[-\u2212]/, "").startsWith(b));
  const [, lead = "", places = "", tail = ""] = LEADS.exec(led ? figure.replace(led, "").replace(/^([-\u2212]?)\s+/, "$1") : figure) ?? [];
  if (!lead || Number(lead.replace("\u2212", "-").replace(/,/g, "")) !== last) return null;
  const first = scaleAt(tail, unit);
  const short = [...tail].length <= 3 && MARK.test(tail) && !/\p{Nd}/u.test(tail) && !ORDINAL.test(tail);
  const named = first && currency && /^\s*[\p{L}\p{Sc}]/u.test(tail.slice(first.length));
  const scale = short && !named ? tail : first;
  return scale ? { scale, decimals: places.length } : null;
}

/** A first template's card as blocks: every card already sent is drawn in the new design from the data it has. */
export function blocksOf(template: string, d: Record<string, unknown>): Block[] {
  switch (template) {
    case "blocks":
      return list(d.blocks).slice(0, 12).flatMap(readBlock);
    case "price": {
      const m = priceModel(d);
      const value = loose(d.value) ?? 0;
      const currency = m.currency ?? "";
      const ranges = m.ranges.map((x) => ({ name: x.name, pts: x.pts, from: value - x.change }));
      const n: Num = { value, currency, unit: "", decimals: decimalsFor(value, m.ranges.flatMap((x) => x.pts.map((p) => p[1])), m.decimals, currency) };
      return [{ type: "trend", num: n, good: "up", kind: "line", ranges: ranges.length ? ranges : [{ name: "", pts: [], from: value }], on: m.on, goal: null, note: "", span: ranges.length > 0, words: "", asked: m.decimals !== null, change: null }, ...factsOf(m.rows), ...textOf(m.note)];
    }
    case "stat": {
      const m = statModel(d);
      // Sent as text it is the agent's words, whatever they look like ("004512", "2026", "1,25"): never read as a number.
      const given = num(d.value);
      const words = given === null ? str(d.value).trim() || "\u2013" : "";
      const value = given ?? m.pts.at(-1)?.[1] ?? 0;
      const facts = m.stats.map((s) => ({ label: s.label, value: s.value, note: "", tone: "" as Tone }));
      const rest: Block[] = [...(facts.length ? [{ type: "facts" as const, items: facts }] : []), ...factsOf(m.rows), ...textOf(m.note)];
      // Its change is said as given. Only a hand on the line has one worked out: from what it was, where its change says
      // that (a percentage of something over nothing), else from the line's first point.
      const change = num(d.change);
      const from = change !== null && change > -100 && given !== null && given > 0 ? value / (1 + change / 100) : (m.pts[0]?.[1] ?? value);
      const g = loose(d.goal);
      const currency = str(d.currency) || ledBy(words);
      const unit = str(d.unit);
      const pts = m.pts.map((p) => p[1]);
      const scaled = scaleIn(words, pts.at(-1), unit, currency);
      // In a scale a decimal is much: "1M" never says 0.8 as "1M", so its points keep what they need over the words' own.
      const decimals = scaled ? Math.max(scaled.decimals, decimalsFor(value, pts, decimalsOf(d))) : decimalsFor(value, [...pts, ...(g === null ? [] : [g])], decimalsOf(d) ?? PLACES.exec(words)?.[1]?.length ?? null, currency);
      return [
        { type: "trend", num: { value, currency, unit, decimals, ...(scaled && { scale: scaled.scale }) }, good: good(d.good, "none"), kind: d.chart === "bars" ? "bars" : "line", ranges: [{ name: "", pts: m.pts, from }], on: 0, goal: g === null ? null : { value: g, label: t("assistant.card.goal") }, note: m.changeNote, span: false, words, asked: decimalsOf(d) !== null, change: change ?? m.change.trim() },
        ...rest,
      ];
    }
    case "compare": {
      const m = compareModel(d);
      return [...sayOf(str(d.verdict)), { type: "options", fields: m.fields, by: str(d.best_by), best: m.best, bestLabel: m.bestLabel, options: m.options }, ...textOf(m.note)];
    }
    case "breakdown": {
      const m = breakdownModel(d);
      const total = loose(d.total) ?? m.items.reduce((s, i) => s + i.value, 0);
      const currency = str(d.currency);
      return [
        { type: "parts", kind: m.donut ? "ring" : "bar", total: { value: total, currency, unit: str(d.unit), decimals: decimalsFor(total, m.items.map((i) => i.value), decimalsOf(d), currency) }, label: m.totalLabel, items: partsOf(m.items) },
        ...textOf(m.note),
      ];
    }
    case "timeline": {
      const m = timelineModel(d);
      return [...sayOf(str(d.big), true), { type: "steps", now: m.now, steps: m.events }, ...textOf(m.note)];
    }
    case "list": {
      const m = listModel(d);
      return [{ type: "items", check: m.check, items: m.items }, ...textOf(m.note)];
    }
    default:
      return [];
  }
}

const stop = (v: unknown): Stop => {
  const o = obj(v);
  return { code: str(o.code), name: str(o.name), time: str(o.time), note: str(o.note) };
};

/** A block an agent composed itself. One that says no figure, or a kind not known, is left out. */
export function readBlock(raw: unknown): Block[] {
  const b = obj(raw);
  switch (b.type) {
    case "trend": {
      if (num(b.value) === null) return [];
      const lead = num(b.value)!;
      // Shortest first, as a price's are: the hub keeps them by the alphabet (1D, 1M, 1W, 1Y).
      const given = Object.entries(obj(b.ranges))
        .map(([name, r]) => {
          const pts = points(Array.isArray(r) ? r : obj(r).points);
          return { name, pts, from: num(obj(r).prev) ?? pts[0]?.[1] ?? lead };
        })
        .sort((x, y) => rangeRank(x.name) - rangeRank(y.name) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
      const flat = points(b.points);
      const ranges = given.length ? given : [{ name: "", pts: flat, from: num(b.prev) ?? flat[0]?.[1] ?? lead }];
      const goal = num(b.goal);
      const n = numOf(b, [...ranges.flatMap((x) => x.pts.map((p) => p[1])), ...(goal === null ? [] : [goal])])!;
      return [{ type: "trend", num: n, good: good(b.good, "none"), kind: b.chart === "bars" ? "bars" : "line", ranges, on: Math.max(0, ranges.findIndex((r) => r.name === b.range)), goal: goal === null ? null : { value: goal, label: str(b.goal_label) || t("assistant.card.goal") }, note: str(b.note), span: b.span === true, words: "", asked: isDecimals(num(b.decimals)), change: null }];
    }
    case "metrics":
      return [
        {
          type: "metrics",
          items: list(b.items)
            .slice(0, 8)
            .flatMap((x) => {
              const o = obj(x);
              const n = numOf(o);
              return n ? [{ label: str(o.label), num: n, delta: num(o.delta), good: good(o.good, "none"), pts: list(o.points).flatMap((p) => num(p) ?? []) }] : [];
            }),
        },
      ];
    case "facts":
      return [{ type: "facts", items: list(b.items).slice(0, 12).map((x) => ({ label: str(obj(x).label), value: str(obj(x).value), note: str(obj(x).note), tone: obj(x).tone === "up" || obj(x).tone === "down" ? (obj(x).tone as Tone) : "" })) }];
    case "route":
      return [{ type: "route", from: stop(b.from), to: stop(b.to), done: Math.max(0, Math.min(1, num(b.done) ?? 0)), via: str(b.via) }];
    case "choice":
      return [
        {
          type: "choice",
          action: str(b.action) || "choose",
          picked: str(b.picked),
          options: list(b.options)
            .slice(0, 12)
            .map((x, i) => ({ id: str(obj(x).id) || String(i), label: str(obj(x).label), votes: Math.max(0, num(obj(x).votes) ?? 0), note: str(obj(x).note) })),
        },
      ];
    case "options":
      return blocksOf("compare", { ...b, verdict: null });
    case "parts":
      return blocksOf("breakdown", { ...b, kind: b.kind === "ring" ? "donut" : "bar" });
    case "steps":
      return blocksOf("timeline", { ...b, events: b.steps, big: null });
    case "items":
      return blocksOf("list", b);
    case "text":
      return textOf(str(b.text));
    default:
      return [];
  }
}

/** Whether a block has anything in it to draw: a list just begun has none, nor has a block whose every row was left out. */
export const filled = (b: Block): boolean => (b.type === "steps" ? b.steps.length > 0 : b.type === "options" || b.type === "choice" ? b.options.length > 0 : b.type === "items" || b.type === "parts" || b.type === "metrics" || b.type === "facts" ? b.items.length > 0 : true);

/** How many rows a block shows in a message before Expand shows them all. */
export const INLINE = 6;
/** Whether Expand has more to give: rows left out, or a plot, a whole or a comparison to read at full size. */
export const hasMore = (blocks: readonly Block[]): boolean =>
  blocks.some((b) => (b.type === "steps" ? b.steps.length > INLINE : b.type === "items" ? b.items.length > INLINE + 1 : b.type === "options" ? b.options.length > 3 : b.type === "parts" || (b.type === "trend" && b.ranges.some((r) => r.pts.length > 1))));

const plainWords = (t: string): string => t.trim().toLowerCase().replace(/\.$/, "");
/** A first template's blocks with its summary under them, the agent's own words, unless they are on the card already. */
export function withSummary(blocks: readonly Block[], c: { title: string; subtitle: string; summary: string }): Block[] {
  const said = [c.title, c.subtitle, ...blocks.flatMap((b) => (b.type === "text" || b.type === "say" ? b.text : []))].map(plainWords);
  return [...blocks, ...(said.includes(plainWords(c.summary)) ? [] : textOf(c.summary))];
}
