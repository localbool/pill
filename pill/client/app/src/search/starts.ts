// Search's Start: the words typed, offered as a new thread's first message (Proposal 12). The offers are a pure rule,
// so a test runs them; a press puts the words in that thread's composer (never sent) and Search opens it.

import { giveSharedWords } from "../platform/shareHandoff";
import { seedNewDraft } from "../deliverables/threadBrief";
import type { ProjectChoice } from "./order";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";

/** One offer: its row's words and where its thread starts (a project's Hive, or null for the assistant at Home). */
export interface StartOffer {
  id: string;
  name: string;
  to: string | null;
}

/**
 * What the words typed can start: a thread with the Hive of the project searched in (or, searching every project, the
 * one shown), then one with the assistant. Searching Home offers no project's Hive. None without words.
 */
export function startOffers(o: {
  words: string;
  choice: ProjectChoice;
  /** The project on screen (`place().project`). */
  here: string | null;
  projectName: (id: string) => string;
  assistant: string;
}): StartOffer[] {
  if (!o.words.trim()) return [];
  const project = o.choice.kind === "project" ? o.choice.id : o.choice.kind === "home" ? null : o.here;
  const named = project ? o.projectName(project) : "";
  return [
    ...(project && named ? [{ id: project, name: t("panels.search.start.hive", { project: named }), to: project }] : []),
    { id: "home", name: t("panels.search.start.assistant", { assistant: o.assistant }), to: null },
  ];
}

/**
 * The words, into the new thread's composer at `to`: given to its field when that screen is drawn now (the field would
 * write a draft over at its next change), else into its draft as a paragraph after what it holds, never twice.
 */
export function seedStart(to: string | null, words: string): void {
  if (!words.trim()) return;
  if (!giveSharedWords({ kind: "new", project: to }, words)) seedNewDraft(to, words);
}
