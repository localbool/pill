// The cards an archive says something on (it can't be listed, or one of its files can't be drawn): a glyph, one short
// line, its tokens, and at most what can be pressed. The surface's own card (`.dlv-fallback`), never another look. A
// button that downloads carries `data-download`, by which the preview's head knows to leave its own out.

import { For, Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Glyph } from "../adapters/shared";
import { sizeWords } from "../../files/progress";
import { PREVIEW_ENTRY_MOST, TAR_MOST, TAR_UNPACKED_MOST } from "./formats";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export interface CardAct {
  label: string;
  run: () => void;
  download?: boolean;
  /** Under way: drawn dim. Pressed again it is still run, which brings its progress back where it was put away. */
  busy?: () => boolean;
}

export function Card(props: { icon: string; line: string; tokens: readonly (string | null | undefined | false)[]; acts?: readonly (CardAct | null | undefined | false)[]; alert?: boolean }): JSX.Element {
  const acts = () => (props.acts ?? []).filter((a): a is CardAct => !!a);
  const tokens = () => props.tokens.filter((t): t is string => !!t);
  return (
    <div class="dlv-fallback dla-tile is-opened dlva-card">
      <Glyph i={props.icon} class="ic dlv-fallback-i" />
      <p class="dlv-fallback-why" role={props.alert ? "alert" : undefined}>
        {props.line}
      </p>
      <Show when={tokens().length}>
        <p class="dlv-fallback-meta">
          <For each={tokens()}>
            {(t) => (
              <span>
                <bdi dir="ltr">{t}</bdi>
              </span>
            )}
          </For>
        </p>
      </Show>
      <Show when={acts().length}>
        <div class={acts().length > 1 ? "dlv-fallback-actions is-pair" : "dlv-fallback-actions"}>
          <For each={acts()}>
            {(a, i) => (
              <button type="button" class={i() === 0 ? "dlv-btn is-primary" : "dlv-btn"} data-download={a.download ? "" : undefined} aria-disabled={a.busy?.() ? "true" : undefined} onClick={() => a.run()}>
                <Show when={a.download}>
                  <Glyph i="i-dl" />
                </Show>
                {a.label}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** What is drawn once it has been waited for `ms`: a read over sooner shows nothing in between. */
export function After(props: { ms: number; children: JSX.Element }): JSX.Element {
  const [due, setDue] = createSignal(false, { ownedWrite: true });
  const timer = setTimeout(() => setDue(true), props.ms);
  onCleanup(() => clearTimeout(timer));
  return <Show when={due()}>{props.children}</Show>;
}

/** Bars where words are on their way: `n` of them. */
export function Bars(props: { n: number; label: string }): JSX.Element {
  return (
    <div class="dlva-bars" role="status" aria-label={props.label}>
      <For each={Array.from({ length: props.n }, (_, i) => i)}>{() => <span class="dlv-skel" />}</For>
    </div>
  );
}

/** Why a tar, or a file of an archive, is not shown for how large it is: the most there may be, as a figure (`no-too-large.test.mjs`). */
export const LIMIT_LINE = {
  get "too-large"() { return t("deliverables.archive.over", { size: sizeWords(TAR_MOST) }); },
  get "too-large-unpacked"() { return t("deliverables.archive.overUnpacked", { size: sizeWords(TAR_UNPACKED_MOST) }); },
  get "entry-too-large"() { return t("deliverables.archive.over", { size: sizeWords(PREVIEW_ENTRY_MOST) }); },
} as const;

/** A figure of an archive's; `dirs`: its folders, which give way where there is no room for all. */
export type Figure = string | { dirs: string };

/** Figures in a row, a dot between each: `15 files · 4 folders · 1.3 MB`. */
export function Figures(props: { of: readonly Figure[] }): JSX.Element {
  const dot = () => <span class="dlva-sep"> · </span>;
  return (
    <bdi dir="ltr">
      <For each={props.of}>
        {(f, i) => (
          <span class={typeof f === "string" ? undefined : "dlva-dirs"}>
            <Show when={i() > 0}>{dot()}</Show>
            {typeof f === "string" ? f : f.dirs}
          </span>
        )}
      </For>
    </bdi>
  );
}
