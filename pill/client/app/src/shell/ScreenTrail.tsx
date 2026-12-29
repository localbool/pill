// A header's trail: the screens above the one shown (`useTrail`), drawn by the kit's `Crumbs`. One line in a header:
// `<ScreenTrail />` before its title, `shape="stacked"` over one that people or agents write.

import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { t } from "../i18n/t";
import { Crumbs, type CrumbsProps } from "../kit/Crumbs";
import { focusOtherSplitPane, openInSplitPane, primary } from "./splitPane";
import type { Crumb } from "./breadcrumbs";
import { useTrail, type TrailOptions } from "./useTrail";

export interface ScreenTrailProps extends Pick<CrumbsProps, "shape" | "label" | "room" | "crowded" | "leaf" | "onGo" | "onMore"> {
  frame?: TrailOptions["frame"];
  at?: TrailOptions["at"];
  here?: TrailOptions["here"];
  /**
   * The trail its screen reads already (`useTrail` `drawn`), for one whose title follows what is drawn: read once. With it
   * `frame`, `at` and `here` are not read: they are the screen's own to give its `useTrail`.
   */
  trail?: () => readonly Crumb[];
}

export function ScreenTrail(props: ScreenTrailProps): JSX.Element {
  // Which of them there are is the screen's own, said once; what each reads is followed.
  const drawn = props.trail
    ? () => props.trail!()
    : useTrail({
        frame: () => props.frame?.() ?? {},
        ...(props.at ? { at: () => props.at!() } : {}),
        here: () => props.here?.() ?? [],
      }).drawn;
  return <Crumbs trail={drawn()} shape={props.shape} label={props.label} room={props.room} crowded={props.crowded} leaf={props.leaf} onGo={props.onGo} onMore={props.onMore} />;
}

/**
 * The second of two panes: the threads above its own, each opened in this pane. The address is the first pane's, so what
 * stands above them there (a routine, a contact, a project) is not named here.
 */
export function SecondPaneTrail(props: { id: string; project: string | null }): JSX.Element {
  const trail = useTrail({ second: true, at: () => ({ project: props.project, screen: { kind: "thread", id: props.id } }), frame: () => ({ split: true }) });
  const threads = createMemo(() => trail.drawn().filter((c) => c.to?.screen.kind === "thread"));
  return (
    <Crumbs
      trail={threads()}
      shape="stacked"
      label={t("common.kit.breadcrumbSecond")}
      onGo={(c) => {
        const at = c.to;
        if (at?.screen.kind !== "thread") return;
        // The first pane's own thread is there already.
        if (at.screen.id === primary()?.id) focusOtherSplitPane();
        else openInSplitPane(at.screen.id, at.project);
      }}
    />
  );
}
