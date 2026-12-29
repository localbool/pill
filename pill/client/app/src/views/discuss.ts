// `pill.discuss` (Built-In Views): what a View hands Pill becomes Pill's own New discussion brief, on the View's own
// project and never anywhere else, never sent: the member reads it above the composer, adds their words and presses
// Send. The bridge has already held the brief to its keys and caps (`sidebar-pages/bridge.ts`).

import { inEnglish } from "../deliverables/inEnglish";
import type { Brief } from "../route";
import type { DiscussBrief } from "../sidebar-pages/types";
import { titleOf, type ViewRow } from "./model";

/** The brief Pill's New discussion opens with for a View's `pill.discuss`. */
export function viewDiscussion(v: Pick<ViewRow, "project" | "title" | "slug" | "deliverable" | "wiki_page">, b: DiscussBrief): Brief {
  return {
    project: v.project ?? null,
    kind: b.kind ?? titleOf(v, inEnglish),
    ...(b.subject ? { subject: b.subject } : {}),
    title: b.title,
    facts: (b.facts ?? []).map(([k, val]) => [k, val] as [string, string]),
    instruction: b.instruction ?? b.title,
    ...(b.prompt ? { prompt: b.prompt } : {}),
    // A View's `context` is never carried: every word that reaches Hive is one the member sees in the brief (its facts and
    // instruction) before Start. A View says what matters in those.
    contextNote: null,
  };
}
