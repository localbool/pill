// What a thing a chip names is called before its title is known, and by a screen reader after it, in the app's language as
// it is read. (`KIND_WORDS` in `thread/composerModel.ts` is the composer's own, in English, kept in what it writes.)

import { t } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";
import type { Key } from "../i18n/types";

const KINDS = {
  project: "threadBoot.entity.kind.project",
  outcome: "threadBoot.entity.kind.outcome",
  item: "threadBoot.entity.kind.task",
  thread: "threadBoot.entity.kind.thread",
  ask: "threadBoot.entity.kind.ask",
  page: "threadBoot.entity.kind.deliverable",
  wiki: "threadBoot.entity.wikiDoc",
  routine: "threadBoot.entity.kind.routine",
  board_post: "threadBoot.entity.boardPost",
  notice: "threadBoot.entity.kind.notice",
  view: "threadBoot.entity.kind.view",
} as const satisfies Record<string, Key>;

/** A kind's word, or none for one the app has no word for. */
export const kindWord = (kind: string): string => (Object.hasOwn(KINDS, kind) ? t(KINDS[kind as keyof typeof KINDS]) : "");
