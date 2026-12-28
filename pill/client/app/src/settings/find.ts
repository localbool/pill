// How a typed word finds a setting: where a word starts ("voice" finds "Brand voice", not "Invoice check"), anywhere in a
// script written without spaces, and every word typed must be found; and which of General's and Agents' rows are drawn. What each
// page and tab finds, with the bundled integrations among them, is `findSettings.ts`: too heavy for the fields that only
// match words (`Form.tsx`, the first screen's). No page here, so the unit tests read it.

import type { Row } from "@pill/sync";
import type { AdvancedFind } from "./advancedWords";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** Whether the record names a setting, wherever the hub files it (a system setting: not a project's). */
const named = (list: Row[], name: string) => list.some((s) => str(s.scope) !== "project" && str(s.name) === name);

/** One find of a page: its row's name, the words a member might type instead, its page, and the Advanced part it is in.
 *  `run`: a find that acts as its page opens, not one row of it. */
export interface PageFind extends Partial<Pick<AdvancedFind, "adv" | "or">> {
  /** Its row's name as the page draws it, in the language the app speaks. */
  name: string;
  /** What its row is found by (`data-find`), the same in every language: its English name, and left out where `name` is that. */
  key?: string;
  words: string;
  path: string[];
  run?: () => void;
}

/**
 * What Settings' search finds a row or a section by (`reveal.ts`, `data-find`): `find`, or its name while that is the
 * English one. One whose name is translated gives `find`, the key its find has.
 */
export const findOf = (props: { find?: string; name?: unknown }): string | undefined => props.find ?? (typeof props.name === "string" ? props.name : undefined);

/** Which of General's rows the page draws: each one the hub's record names, on whichever tab the hub files it. */
export function generalDrawn(list: Row[]) {
  return {
    yourName: named(list, "Your name"),
    // Filed under the Assistant by the hub (`settings.rs`), drawn in General (section 7.12).
    mergeDrafts: named(list, "Merge drafts to one person"),
    timeZone: named(list, "Time zone"),
    // A hub from before the assistant's picture (Wave 1) cannot keep one: no row, no find.
    assistantPicture: named(list, "Assistant's picture"),
  };
}

/** The section that adds Pill's AppImage to a Linux desktop's menu (`DesktopIntegrationSection.tsx`): by this name wherever it is opened from. */
export const APPLICATIONS = "Applications";

/** General's Language row, by what the search finds it by. */
export const LANGUAGE = "Language";

/** Which of Agents' rows the page draws, as `generalDrawn` says General's. */
export function agentsDrawn(list: Row[]) {
  return {
    approvals: named(list, "Approvals"),
    autoSettle: named(list, "Auto-settle"),
    autoCompactIdle: named(list, "Auto-compact idle threads"),
  };
}

/** True when every typed word starts a word of `text`; in a script written without spaces, anywhere. */
export function wordsFound(text: string, typed: string): boolean {
  const hay = text.toLowerCase();
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  return words.every((w) => {
    if (/[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(w)) return hay.includes(w);
    const at = (from: number): boolean => {
      const i = hay.indexOf(w, from);
      if (i < 0) return false;
      return i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1]!) || at(i + 1);
    };
    return at(0);
  });
}

/**
 * What a long choice's search finds, best first: the options whose name has the words, then those found by their second
 * line or their other words alone ("london": London before Auto-detect, whose line says the hub is there). Each keeps the
 * list's order. Nothing typed finds them all.
 */
export function optionsFound<T extends { name: string; tag?: string; hint?: string; keywords?: string }>(options: readonly T[], typed: string): readonly T[] {
  const want = typed.trim();
  if (!want) return options;
  const named: T[] = [];
  const other: T[] = [];
  for (const o of options) {
    if (wordsFound(o.name, want)) named.push(o);
    else if (wordsFound(`${o.name} ${o.tag ?? ""} ${o.hint ?? ""} ${o.keywords ?? ""}`, want)) other.push(o);
  }
  return [...named, ...other];
}
