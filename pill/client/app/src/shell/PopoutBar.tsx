// A pop-out window's one bar (Wave N3, `?popout=1`): what it shows as a token (Deliverable, Inbox Ask, Thread) and the
// project it is in unless the screen's own header says it, then "Open in main". The system's own title bar is above it (the desktop app keeps the native
// chrome), so the bar has no close button and no title of its own; the surface under it is the screen itself.

import { Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { hashOf, place } from "../route";
import { inboxHistoryActive } from "../asks/historyOffered";
import { useModel } from "../model";
import { Ic, ProjectIcon, str } from "../ui";
import { POPOUT_KIND_WORD, openInMainWindow, popoutKindOf } from "./popout";

export function PopoutBar(): JSX.Element {
  const m = useModel();
  const route = () => hashOf(place());
  const kind = () => popoutKindOf(route());
  // The project once in the window: none here while the screen's own header names it, as its title (the project's page) or
  // in its scope's pill (the Inbox, a new discussion). A pop-out's trail never does (`trailIn`).
  const named = () => {
    const s = place().screen;
    return s.kind === "none" || s.kind === "overview" || s.kind === "onboarding" || s.kind === "new" || (s.kind === "needs" && !s.ask && !s.notice && !inboxHistoryActive(s));
  };
  const project = createMemo(() => {
    const id = named() ? null : place().project;
    return id ? (m.projects().find((p) => str(p.id) === id) ?? null) : null;
  });
  return (
    <header class="pob" aria-label={t("shell.popout.window")}>
      <div class="pob-ctx">
        <Show when={kind()}>{(k) => <span class="pob-tok">{POPOUT_KIND_WORD[k()]}</span>}</Show>
        <Show when={project()}>
          {(p) => (
            <span class="pob-tok pob-prj">
              <ProjectIcon name={str(p().name) || t("common.project")} icon={p().icon} class="pob-pi" />
              <span class="one">{str(p().name) || t("common.project")}</span>
            </span>
          )}
        </Show>
      </div>
      <button type="button" class="btn pob-main" onClick={() => void openInMainWindow(route())}>
        <Ic i="i-open" class="ic s" />
        {t("shell.popout.openInMain")}
      </button>
    </header>
  );
}
