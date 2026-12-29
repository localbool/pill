// About this view (Sidebar Pages S4, Surface 3): where it sits, its address, its version and when it last changed, the
// thread that made it (opened by its name), its datasets with how each stands, its actions with where each runs and
// whether it may, and the sites the member lets it open with no ask, each with its Remove.
// Flat groups a tone over the sheet, the View's facts on one rail, its datasets and its actions: labelled rows, never
// prose; what a machine reads (an address, a dataset, an action) is in the code face; no id is shown but through Copy ID.

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { Facts, type Fact } from "../kit/Row";
import { toast } from "../kit/Toast";
import { copyText } from "../clipboard";
import { useModel } from "../model";
import { openThread } from "../route";
import { useRow, useRowsLoaded } from "../sync";
import { fullTime } from "../times";
import { Ic, now, str } from "../ui";
import { blockedBy, whereRuns } from "./approvals";
import { approverOf, dataWord, freshnessOf, pendingActions, titleOf, whenWords, type ViewAction, type ViewDataset, type ViewRow } from "./model";
import "../i18n/catalogs/en/views";
import "../i18n/catalogs/en/viewRows";
import { t } from "../i18n/t";

const noData = () => dataWord("never-ran");

/** What a machine reads, left to right on any page. */
const Code = (props: { children: JSX.Element }): JSX.Element => (
  <code class="vw-code" dir="ltr">
    {props.children}
  </code>
);

/**
 * `sets`: the View's datasets and how each stands; with none (not read yet, never filled, or a hub that offers none of it) they are only named.
 * `sites`: the hosts it may open with no ask (`links.ts`), which `onTakeBack` takes back; none, no group.
 */
export function AboutSheet(props: { open: boolean; view: ViewRow; sets: readonly ViewDataset[] | null; sites: readonly string[]; onTakeBack: (host: string) => void; onClose: () => void }): JSX.Element {
  const m = useModel();
  const nodes = useRowsLoaded("node", () => ({ kind: "node" }));
  const thread = useRow("thread", () => props.view.created_by_thread);
  const sidebar = () => (props.view.project ? str(m.projects().find((p) => p.id === props.view.project)?.name) || t("views.about.aProject") : t("viewRows.home"));
  const waiting = createMemo(() => new Set(pendingActions(props.view).map((a) => a.name)));
  const datasets = createMemo(() => [...new Set(props.view.actions.map((a) => a.dataset).filter((d): d is string => !!d))]);
  // An action that names no machine runs nowhere until it is published again, nor does one whose machine was removed,
  // approved or not; one on no machine of anyone's runs in a sandbox. One nobody can approve says what is in the way.
  const who = (a: ViewAction) => approverOf(a.target_node, null, nodes.rows(), [], nodes.loaded());
  const approved = (a: ViewAction) => !!a.target_node && who(a) !== "removed" && !waiting().has(a.name);
  const state = (a: ViewAction) => (!a.target_node ? t("views.about.noMachine") : approved(a) ? t("views.about.approved") : (blockedBy(who(a)) ?? t("views.about.waitsForApproval")));
  const stands = (d: ViewDataset) => (d.waiting ? t("views.about.waitsForItsMachine") : dataWord(d.state));
  /** When its data last came, never when a refresh failed; else that it has none, unless that is how it stands. */
  const filled = (d: ViewDataset) => (d.at ? freshnessOf(d.at, now()) : stands(d) === noData() ? "" : noData());
  const settled = (d: ViewDataset) => !d.waiting && (d.state === "fresh" || d.state === "refreshing");
  const facts = (): Fact[] => [
    { k: t("views.about.sidebar"), v: sidebar() },
    { k: t("views.about.address"), v: <Code>{props.view.slug}</Code> },
    { k: t("views.about.version"), v: <span class="num">{`v${props.view.version}`}</span> },
    { k: t("views.about.lastUpdated"), v: <span title={fullTime(props.view.updated_at)}>{whenWords(props.view.updated_at, now())}</span> },
    ...(props.view.created_by_thread
      ? [
          {
            k: t("views.about.madeIn"),
            v: (
              <button type="button" class="vw-link" onClick={() => (props.onClose(), openThread(props.view.created_by_thread!, props.view.project))}>
                {str(thread()?.title).trim() || t("views.about.itsThread")}
              </button>
            ),
          },
        ]
      : []),
    ...(props.sets?.length
      ? []
      : [
          {
            k: t("views.about.data"),
            v: datasets().length ? (
              <ul class="vw-names">
                <For each={datasets()}>
                  {(d) => (
                    <li>
                      <Code>{d}</Code>
                    </li>
                  )}
                </For>
              </ul>
            ) : (
              t("views.about.none")
            ),
          },
        ]),
  ];
  let sites: HTMLUListElement | undefined;
  /** Takes a site back; the focus goes to the next one's Remove, else the last's, else the sheet's Close. */
  const takeBack = (host: string, at: number) => {
    const sheet = sites?.closest(".u-sheet");
    props.onTakeBack(host);
    requestAnimationFrame(() => {
      const left = sheet?.querySelectorAll<HTMLElement>(".vw-sites button") ?? [];
      (left[Math.min(at, left.length - 1)] ?? sheet?.querySelector<HTMLElement>(".u-sheet-x"))?.focus();
    });
  };
  const copyId = async () => toast((await copyText(props.view.id)) ? t("views.copied") : t("views.copyFailed"));
  return (
    <Sheet open={props.open} title={t("views.about.aboutThisView")} label={t("views.about.titled", { title: titleOf(props.view) })} onClose={props.onClose} class="vw-sheet vw-about" foot={<Btn icon="i-copy" onClick={() => void copyId()}>{t("views.about.copyId")}</Btn>}>
      <div class="vw-set u-on-float">
        <Facts facts={facts()} label={t("views.about.aboutThisView")} />
      </div>
      <Show when={props.sets?.length}>
        <h3 class="vw-h3">
          {t("views.about.data")} <span class="vw-n num">{props.sets?.length}</span>
        </h3>
        <ul class="vw-ledger vw-set u-on-float" aria-label={t("views.about.data")}>
          <For each={props.sets ?? []} keyed={(d) => d.name}>
            {(d) => (
              <li class="vw-lrow">
                <span class="vw-lt">
                  <span class="vw-ln">
                    <Code>{d().name}</Code>
                  </span>
                  <Show when={filled(d())}>
                    {(words) => (
                      <span class="vw-ls num">
                        <span title={d().at ? fullTime(d().at) : undefined}>{words()}</span>
                      </span>
                    )}
                  </Show>
                </span>
                <span class="vw-le">
                  <span class="u-chip" data-needs={settled(d()) ? undefined : ""}>
                    <Show when={d().state === "failed"}>
                      <Ic i="i-fault" class="u-ic" />
                    </Show>
                    {stands(d())}
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.view.actions.length}>
        <h3 class="vw-h3">
          {t("views.about.actions")} <span class="vw-n num">{props.view.actions.length}</span>
        </h3>
        <ul class="vw-ledger vw-set u-on-float" aria-label={t("views.about.actions")}>
          <For each={props.view.actions}>
            {(a) => (
              <li class="vw-lrow">
                <span class="vw-lt">
                  <span class="vw-ln">
                    <Code>{a.name}</Code>
                  </span>
                  <Show when={whereRuns(a.target_node, nodes.rows(), nodes.loaded())}>{(at) => <span class="vw-ls">{at()}</span>}</Show>
                </span>
                <span class="vw-le">
                  <span class="u-chip" data-needs={approved(a) ? undefined : ""}>
                    {state(a)}
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.sites.length}>
        <h3 class="vw-h3">
          {t("views.about.allowedSites")} <span class="vw-n num">{props.sites.length}</span>
        </h3>
        <ul ref={(el) => (sites = el)} class="vw-ledger vw-set vw-sites u-on-float" aria-label={t("views.about.allowedSites")}>
          <For each={props.sites}>
            {(host, i) => (
              <li class="vw-lrow">
                <span class="vw-lt">
                  <span class="vw-ln">
                    <Code>{host}</Code>
                  </span>
                </span>
                <span class="vw-le">
                  <Btn aria-label={t("views.about.removeHost", { host })} onClick={() => takeBack(host, i())}>
                    {t("views.about.remove")}
                  </Btn>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Sheet>
  );
}
