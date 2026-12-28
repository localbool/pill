// Cross-discussion provenance (Hive Mind v2 legibility): what reached a Discussion from its siblings, said as a quiet
// chip "from '<Discussion>', 2m ago". Three sources, best first, at most `PROVENANCE_MOST`:
//
//   1. a decision settled here that took the place of another Discussion's (`supersedes`);
//   2. active decisions from other Discussions of the project that bear on this one: a shared linked Outcome, or words
//      alike by the hub's matcher (`collisions.ts`);
//   3. HM-6's per-turn context lines, `[Relevant project context] ... (from '<source>', <age>)`, when a transcript
//      carries them, their source matched to a Discussion of the project by its title.
//
// Pure: rows and text in, chips out.

import { Corpus, like, wordsOf } from "./collisions";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";

type R = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The most chips one Discussion shows. */
export const PROVENANCE_MOST = 3;
/** The newest active sibling decisions read for one Discussion's chips. */
export const SIBLINGS_SCANNED = 200;

/**
 * Whether a thread is a project's Discussion, where the strip is drawn: never a routine's run, a hidden check-in or a
 * helper a thread started (`listedThread`'s rules, from the whole row).
 */
export function isProjectDiscussion(row: R | null | undefined): boolean {
  if (!row || !s(row.project)) return false;
  const origin = (row.origin ?? {}) as R;
  if (s(origin.kind) === "routine" || origin.hidden === true) return false;
  return s((row.parent as R | undefined)?.as) !== "helper";
}

export type ChipKind = "supersedes" | "decision" | "context";
export interface ProvenanceChip {
  key: string;
  kind: ChipKind;
  /** The Discussion it came from, when known. */
  thread: string | null;
  /** The source's name when no Discussion is known for it (HM-6's own words). */
  source?: string;
  /** What it is: a decision's title, or the context line's words. */
  what: string;
  /** When, as a time; or an age in the hub's own words (`2m`). */
  at?: number;
  age?: string;
  /** The decision it is about. */
  decision?: string;
}

const outcomesOf = (t: R | null | undefined): string[] => (Array.isArray(t?.outcomes) ? (t!.outcomes as unknown[]).map(s).filter(Boolean) : []);

/** (1) Decisions settled here that replaced another Discussion's decision. */
export function supersedingChips(thread: string, decisions: readonly R[]): ProvenanceChip[] {
  const byId = new Map(decisions.map((d) => [s(d.id), d]));
  const out: ProvenanceChip[] = [];
  for (const d of decisions) {
    if (s(d.status) !== "active" || s(d.thread) !== thread || !s(d.supersedes)) continue;
    const old = byId.get(s(d.supersedes));
    const from = s(old?.thread);
    if (!old || !from || from === thread) continue;
    out.push({ key: `sup:${s(d.id)}`, kind: "supersedes", thread: from, what: t("project.source.replaces", { title: s(old.title) }), at: num(old.at) || undefined, decision: s(d.id) });
  }
  return out;
}

/**
 * (2) Active decisions from other Discussions that bear on this one: one linked to an Outcome this Discussion is also
 * linked to, or one whose words are alike this Discussion's (its title and short description). Best first.
 */
export function relevantSiblingChips(thread: R, decisions: readonly R[], threadsById: ReadonlyMap<string, R>, most = PROVENANCE_MOST): ProvenanceChip[] {
  const me = s(thread.id);
  const mine = new Set(outcomesOf(thread));
  // The newest active decisions alone: the work stays bounded however many the project keeps.
  const others = decisions
    .filter((d) => s(d.status) === "active" && s(d.thread) && s(d.thread) !== me)
    .sort((a, b) => num(b.at) - num(a.at))
    .slice(0, SIBLINGS_SCANNED);
  if (others.length === 0) return [];
  // What this Discussion is about: its title and short description, and what it settled itself (its own active
  // decisions), so a sibling's decision alike one settled here bears on it.
  const own = decisions.filter((d) => s(d.status) === "active" && s(d.thread) === me).map((d) => `${s(d.title)} ${s(d.statement)}`);
  const here = wordsOf(s(thread.title), [s(thread.short_desc) || s(thread.summary), ...own].join(" "));
  const words = others.map((d) => wordsOf(s(d.title), s(d.statement)));
  const corpus = new Corpus([here, ...words]);
  const scored: { d: R; score: number }[] = [];
  others.forEach((d, i) => {
    const sharesOutcome = outcomesOf(threadsById.get(s(d.thread))).some((o) => mine.has(o));
    const hit = like(here, words[i]!, corpus);
    const score = (sharesOutcome ? 1 : 0) + (hit?.score ?? 0);
    if (score > 0) scored.push({ d, score });
  });
  scored.sort((a, b) => b.score - a.score || num(b.d.at) - num(a.d.at));
  return scored.slice(0, most).map(({ d }) => ({ key: `dec:${s(d.id)}`, kind: "decision" as const, thread: s(d.thread), what: s(d.title), at: num(d.at) || undefined, decision: s(d.id) }));
}

/** HM-6's context block's head. */
export const CONTEXT_HEAD = "[Relevant project context]";
const FROM = /\(from '((?:[^'\\]|\\.)+)'(?:,\s*([^)]*))?\)\s*\.?\s*$/;

export interface ContextLine {
  source: string;
  age?: string;
  what: string;
}

/**
 * (3) The lines of HM-6 context blocks in a text: after a `[Relevant project context]` head, each line ending in
 * `(from '<source>', <age>)`, until a blank line or another bracketed head. Lines that say no source are left out.
 */
export function parseContextLines(text: string): ContextLine[] {
  const out: ContextLine[] = [];
  if (!text || !text.includes(CONTEXT_HEAD)) return out;
  let inside = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(CONTEXT_HEAD)) {
      inside = true;
      const rest = line.slice(CONTEXT_HEAD.length).trim();
      if (rest) push(rest);
      continue;
    }
    if (!inside) continue;
    if (!line || (line.startsWith("[") && !line.startsWith("[["))) {
      inside = false;
      continue;
    }
    push(line);
  }
  return out;

  function push(line: string) {
    const m = FROM.exec(line);
    if (!m) return;
    const source = m[1]!.replace(/\\'/g, "'").trim();
    const age = (m[2] ?? "").trim();
    const what = line.slice(0, m.index).replace(/^[-*•]\s*/, "").trim();
    if (!source) return;
    out.push({ source, ...(age ? { age } : {}), what });
  }
}

/** HM-6 lines as chips: each source matched to a project Discussion by its title (case aside), never this one. */
export function contextChips(lines: readonly ContextLine[], threads: readonly R[], self: string): ProvenanceChip[] {
  const byTitle = new Map<string, string>();
  for (const t of threads) {
    const title = s(t.title).trim().toLowerCase();
    if (title && !byTitle.has(title)) byTitle.set(title, s(t.id));
  }
  const out: ProvenanceChip[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const id = byTitle.get(l.source.toLowerCase()) ?? null;
    if (id === self) continue;
    const key = `ctx:${id ?? l.source}:${l.what}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, kind: "context", thread: id, ...(id ? {} : { source: l.source }), what: l.what || l.source, ...(l.age ? { age: l.age } : {}) });
  }
  return out;
}

/**
 * The chips, best first, at most `most`: one per source Discussion (its best: a replaced decision before a sibling's,
 * before a context line) and one per decision. HM-6's context lines (`context`) are taken only when given: the strip
 * gives none today, as the hub keeps that context out of the transcript (see ProvenanceChips.tsx).
 */
export function provenanceChips(input: { thread: R; decisions: readonly R[]; threads: readonly R[]; context?: readonly ContextLine[] }, most = PROVENANCE_MOST): ProvenanceChip[] {
  const me = s(input.thread.id);
  if (!me) return [];
  const byId = new Map(input.threads.map((t) => [s(t.id), t]));
  const all = [
    ...supersedingChips(me, input.decisions),
    ...relevantSiblingChips(input.thread, input.decisions, byId, most),
    ...contextChips(input.context ?? [], input.threads, me),
  ];
  const out: ProvenanceChip[] = [];
  const decided = new Set<string>();
  const from = new Set<string>();
  for (const c of all) {
    if (c.decision && decided.has(c.decision)) continue;
    const source = c.thread ?? `source:${c.source ?? ""}`;
    if (from.has(source)) continue;
    if (c.decision) decided.add(c.decision);
    from.add(source);
    out.push(c);
    if (out.length >= most) break;
  }
  return out;
}

/** FIRST STRONG ISOLATE and POP DIRECTIONAL ISOLATE: plain text's `<bdi>`, for words with no markup (a `title`). */
const FSI = "\u2068";
const PDI = "\u2069";

/** Controls that open or close an embedding, an override or an isolate (LRE…RLO, LRI…PDI). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * Words kept apart from what stands around them, running their own way (plain text's `<bdi dir="auto">`). Any such
 * control they hold of their own is dropped first: a stray PDI would end the isolate early, a stray FSI would take its
 * PDI, and either would let the name reach the words after it.
 */
export function isolate(words: string): string {
  const own = words.replace(BIDI_CONTROLS, "");
  return own ? `${FSI}${own}${PDI}` : "";
}

/** Marks that say a direction and draw nothing (LRM, RLM, ALM): kept in a name, but no name on their own. */
const BIDI_MARKS = /[\u200E\u200F\u061C]/g;

/** Words with none of their own embedding, override or isolate controls, then trimmed (a control may hide a space). */
const plain = (words: string): string => {
  const own = words.replace(BIDI_CONTROLS, "").trim();
  return own.replace(BIDI_MARKS, "").trim() ? own : "";
};

/** A source's name as every part of its chip says it (its words, their direction, its tooltip): trimmed, never blank. */
export function sourceName(title: string | null | undefined): string {
  return plain(title ?? "") || t("project.source.another");
}

/**
 * A letter of a right-to-left script (Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic, Adlam), or RLM or ALM.
 * By `Script_Extensions`, so a letter several of them share (the tatweel, U+0640) counts. No script newer than
 * Unicode 9: an older Safari refuses the whole expression over a name it does not know.
 */
const RTL_FIRST = /[\u200F\u061C\p{Script_Extensions=Hebrew}\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Thaana}\p{Script_Extensions=Nko}\p{Script_Extensions=Samaritan}\p{Script_Extensions=Mandaic}\p{Script_Extensions=Adlam}]/u;

/**
 * Which way a name runs, by its first letter or direction mark (LRM, RLM, ALM), whichever comes first (HTML's
 * `dir="auto"`, worked out here): said as the name's own `dir`, so it is cut at its own end. Chrome keeps a `dir="auto"`
 * element's first reading when its words change in place (a Discussion renamed under a drawn chip or in the sidebar), so
 * the direction is never left to it.
 */
export function nameDir(words: string): "ltr" | "rtl" {
  const first = /[\p{L}\u200E\u200F\u061C]/u.exec(words);
  return first && RTL_FIRST.test(first[0]) ? "rtl" : "ltr";
}

/**
 * A chip's words: "from '<Discussion>', 2m ago" (the time said by the caller's clock words), for a `title` tooltip.
 * The name is isolated (FSI…PDI) inside its quotes, as the chip's own `<bdi>` is: an Arabic or Hebrew name never pulls
 * the time's number across it, nor the words around it out of order.
 */
export function chipWords(sourceTitle: string, ago: string): string {
  const name = isolate(sourceName(sourceTitle));
  return ago ? t("project.source.fromWhen", { name, ago }) : t("project.source.from", { name });
}

/** A chip's tooltip: what it is, then where it came from; what it is isolated too (a decision's title may be RTL). */
export function chipTitle(what: string | undefined, sourceTitle: string, ago: string): string {
  const w = isolate(plain(what ?? ""));
  return w ? `${w} \u2014 ${chipWords(sourceTitle, ago)}` : chipWords(sourceTitle, ago);
}

/** HM-6 says an age as the hub words it (`2m`, `3 hours`): "ago" is added unless it says so already. */
export function ageWords(age: string | undefined): string {
  const a = (age ?? "").trim();
  if (!a) return "";
  return /\bago$|^just now$|^now$/i.test(a) ? a : t("project.source.ago", { time: a });
}

/** The words a transcript entry holds: its `text`, or its parts' (`content[].text`). */
function entryText(entry: unknown): string {
  if (!entry || typeof entry !== "object") return "";
  const e = entry as R;
  if (typeof e.text === "string") return e.text;
  const parts = Array.isArray(e.content) ? (e.content as R[]) : [];
  return parts.map((p) => (p && typeof p === "object" && typeof p.text === "string" ? p.text : "")).join("\n");
}

/** How many of a window's newest pieces are read for HM-6 context lines. */
export const CONTEXT_PIECES = 40;

/** HM-6 context lines in a window's newest pieces, newest last; nothing to read is nothing. */
export function contextInPieces(pieces: readonly { entry?: unknown }[] | null | undefined): ContextLine[] {
  if (!pieces?.length) return [];
  const out: ContextLine[] = [];
  for (const p of pieces.slice(-CONTEXT_PIECES)) {
    const text = entryText(p.entry);
    if (text.includes(CONTEXT_HEAD)) out.push(...parseContextLines(text));
  }
  return out;
}
