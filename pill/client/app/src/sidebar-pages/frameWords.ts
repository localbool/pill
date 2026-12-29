// What the kit says itself inside a View's frame (a chart's kind, `Move to`, `Nothing here`), in the app's language. The
// frame is a page of its own that holds none of the app's words, so they go in with its bootstrap (frame.ts
// `BootConfig.words`), as it is mounted: a View open as the language changes is mounted again (`views/ViewScreen.tsx`).

import "../i18n/catalogs/en/views";
import { activeLocale } from "../i18n/store";
import { t } from "../i18n/t";
import { cjkTail } from "../viz/cjkFonts";
import type { ChartWords } from "./charts";
import type { Kit3Words, UiWords } from "./ui";

export interface FrameWords {
  ui: UiWords & Kit3Words;
  charts: ChartWords;
}

/** The frame's words, or none in English: the kit has those itself (`test/i18n-wave-i6.test.mjs` holds the two alike). */
export function frameWords(): FrameWords | undefined {
  const tail = cjkTail(activeLocale());
  if (activeLocale() === "en" || !tail) return undefined;
  // `{label}` stays as it is written: the kit puts a Page's own label there.
  const label = "{label}";
  return {
    ui: {
      moveTo: t("views.kit.moveTo"),
      clear: t("views.kit.clear"),
      search: t("views.kit.search"),
      searchIn: t("views.kit.searchIn", { label }),
      resize: t("views.kit.resize", { label }),
      empty: t("views.kit.empty"),
      back: t("views.kit.back"),
      removed: t("views.kit.removed"),
      added: t("views.kit.added"),
      failed: t("views.kit3.failed"),
      running: t("views.kit3.running"),
      queued: t("views.kit3.queued"),
      passed: t("views.kit3.passed"),
      cancelled: t("views.kit3.cancelled"),
      skipped: t("views.kit3.skipped"),
      noChecks: t("views.kit3.noChecks"),
      working: t("views.kit3.working"),
      waiting: t("views.kit3.waiting"),
      finished: t("views.kit3.finished"),
      stopped: t("views.kit3.stopped"),
      openThread: t("views.kit3.openThread"),
      discuss: t("views.kit3.discuss"),
      unified: t("views.kit3.unified"),
      split: t("views.kit3.split"),
      view: t("views.kit3.view"),
      line: t("views.kit3.line"),
      lines: t("views.kit3.lines"),
      noPreview: t("views.kit3.noPreview"),
      renamedFrom: t("views.kit3.renamedFrom"),
    },
    charts: { stackedBar: t("views.kit.stackedBar"), bar: t("views.kit.bar"), line: t("views.kit.line"), sparkline: t("views.kit.sparkline"), ...tail },
  };
}
