// "Access" drawn in a ledger page's own rows (`.us-page`: a machine's page, a place's page), each row holding at once
// (`reach.set`). Its own leaf file: it draws with DetailParts' sections, and DetailParts reads Reach, so living in
// Reach would make the two import each other.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Reach, ReachTarget, Row } from "@pill/sync";
import type { Wrote } from "./Form";
import { str } from "../ui";
import { LChoice, LSubset } from "./Form";
import { LRows, LSection } from "./DetailParts";
import { Confirm as AskFirst } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { PERSONAL, SEALED, askedLead, askedOk, useReachEdit, usedByWords } from "./Reach";
import { PERSONAL_ONLY, inheritModeOf, inheritModes } from "./resourceReach";
import type { InheritMode } from "./resourceReach";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

/** Options for a list, with every one already chosen that the list no longer offers (an archived project), by name. */
export const withChosen = (options: Array<{ value: string; name: string }>, chosen: readonly string[], nameOf: (id: string) => string) => {
  const offered = new Set(options.map((o) => o.value));
  return [...options, ...chosen.filter((v) => !offered.has(v)).map((v) => ({ value: v, name: nameOf(v) }))];
};

/**
 * The section "Access" of a page drawn as a ledger (`.us-page`: a machine's page, a place's page): who may use it, each
 * row holding at once (`reach.set`), as `ReachSection` holds it (the same `useReachEdit`), in the ledger's own rows
 * (`LChoice`, `LSubset`). No sheet stands in for the page. A choice of "some" opens its list first and holds once one is
 * named; Close puts the choice back. A change that would take it from threads that stand on it now asks first ("{name}
 * is in use", "Unbind them"); its yes sends the change with `force`, and Cancel puts the row back. Any other refusal is
 * said in a toast and the row goes back to what is saved. No row waits disabled: a change made while one is out goes
 * after it, built on it.
 */
export function LReachSection(props: {
  target: ReachTarget;
  /** The row whose `reach` is drawn: for a thing that inherits, what it follows now (its own, else what it inherits). */
  row: Row;
  name: string;
  /** The section's name; left out, "Access". */
  section?: string;
  /**
   * A thing that inherits a reach (an Isolated VM: its machine's; a sandbox provider: everywhere): a row first, "Mode"
   * unless `label` names it, `same` (what it inherits, in words: "Same as this machine", "Everywhere"), "Personal &
   * Home only" or "Custom", and the rows below only while it sets its own. `inheriting`: it sets none of its own now.
   * `from`: the reach it inherits. `said`: that, in a few words, under that row while it follows it.
   */
  inherit?: { inheriting: boolean; from: Reach; same: string; said?: string; label?: string };
  data?: Record<`data-${string}`, string>;
}): JSX.Element {
  const { name, channels, why, busy, inheriting, r, p, atHome, live, comps, threads, threadsPage, setThreadsOpen, sealed, except, only, inComps, someThreads, kinds, held, answering, unbind, asking, setAsking, reset, set, patch, pickProjects, pickHome, picking, dismiss, cancel, root } = useReachEdit(props);
  /** From a list's Done (`LSubset` says nothing itself): a refusal is said in a toast. */
  const patchList = (change: Partial<Reach>) => void patch(change).then((w) => w === true || toast({ text: typeof w === "string" && w ? w : t("settingsInline.form.notChanged"), tone: "fault" }));
  // Custom picked over Personal & Home only: its rows are what is edited now, so Mode says Custom though they match.
  const [customizing, setCustomizing] = createSignal(false);
  const modeName = () => props.inherit?.label ?? t("settings.lReach.mode");
  const mode = (): InheritMode => inheritModeOf(inheriting(), r(), customizing());
  /**
   * A Mode picked: what it inherits (`inherit: true`), Personal & Home only, or Custom (from what it inherits: its own,
   * starting as what it follows now, so nothing changes until a row does). Refused for threads that stand on it, the
   * question asks first, as any row's change does.
   */
  const pickMode = (v: string): Promise<Wrote> | Wrote => {
    picking(modeName());
    setCustomizing(v === "custom");
    if (v === "inherit") return set(null);
    if (v === "home") return set(PERSONAL_ONLY);
    // Built on the lane's latest (what was last sent, else what it follows now), never on the row as it was: a pick of
    // Custom right after Personal & Home only keeps it, even before the row's echo comes.
    return inheriting() ? set((from) => from) : true;
  };
  const own = () => !props.inherit || !inheriting();
  return (
    <LSection find={props.section ?? "Access"} name={props.section ?? t("settingsInline.detailParts.access")} data={props.data}>
      <LRows>
        <Show when={props.inherit}>
          {(inh) => (
            <Show when={String(reset())} keyed>
              {(_drawn) => <LChoice name={modeName()} line={inheriting() ? inh().said : undefined} value={mode()} options={inheritModes(inh().same)} refused={t("settingsInline.form.notChanged")} onChange={pickMode} />}
            </Show>
          )}
        </Show>
        <Show when={own()}>
          <Show when={String(reset())} keyed>
            {(_drawn) => (
              <LChoice
                find="Projects" name={t("settingsInline.settings.projects")}
                line={sealed() && (p().kind === "all" || p().kind === "only") ? SEALED() : undefined}
                value={asking() === "which" ? "only" : asking() === "compartments" ? "compartments" : p().kind}
                options={kinds()}
                refused={t("settingsInline.form.notChanged")}
                onChange={pickProjects}
              />
            )}
          </Show>
          <Show when={p().kind === "all" && live().length > 1}>
            <LSubset name={t("settingsInline.reach.except")} options={withChosen(live(), except(), name.project)} value={except()} none={t("settingsInline.projectPage.none")} many="projects" search={t("settingsInline.skills.searchProjects")} onChange={(v) => patchList({ except: v })} />
          </Show>
          <Show when={p().kind === "only" || asking() === "which"}>
            <LSubset
              name={t("settingsInline.reach.whichProjects")}
              options={withChosen(live(), only(), name.project)}
              value={only()}
              none={t("settingsInline.projectPage.none")}
              many="projects"
              least={1}
              search={t("settingsInline.skills.searchProjects")}
              openFirst={asking() === "which"}
              onChange={(v) => (setAsking(""), patchList({ projects: { kind: "only", projects: v }, except: [] }))}
              onDismiss={dismiss}
            />
          </Show>
          <Show when={p().kind === "compartments" || asking() === "compartments"}>
            <LSubset
              name={t("settingsInline.reach.whichCompartments")}
              options={withChosen(comps(), inComps(), name.compartment)}
              value={inComps()}
              none={t("settingsInline.projectPage.none")}
              many="compartments"
              least={1}
              openFirst={asking() === "compartments"}
              onChange={(v) => (setAsking(""), patchList({ projects: { kind: "compartments", compartments: v }, except: [] }))}
              onDismiss={dismiss}
            />
          </Show>
          <Show when={String(reset())} keyed>
            {(_drawn) => (
              <LChoice
                name={PERSONAL()}
                value={asking() === "threads" ? "only" : atHome().kind}
                options={[
                  { value: "all_outside", name: t("settingsInline.reach.allThreads") },
                  { value: "only", name: t("settingsInline.reach.someThreads") },
                  { value: "none", name: t("settingsInline.projectPage.none") },
                ]}
                refused={t("settingsInline.form.notChanged")}
                onChange={pickHome}
              />
            )}
          </Show>
          <Show when={atHome().kind === "only" || asking() === "threads"}>
            <LSubset
              name={t("settingsInline.reach.whichThreads")}
              options={threads()}
              value={someThreads()}
              none={t("settingsInline.projectPage.none")}
              many="threads"
              least={1}
              openFirst={asking() === "threads"}
              more={threadsPage}
              onOpenChange={setThreadsOpen}
              onChange={(v) => (setAsking(""), patchList({ threads: { kind: "only", threads: v } }))}
              onDismiss={dismiss}
            />
          </Show>
          <Show when={channels().length}>
            <LSubset name={t("settingsInline.channels.channels")} options={channels().map((c) => ({ value: str(c.name), name: str(c.name) }))} value={r().lines ?? []} none={t("settingsInline.projectPage.none")} many="channels" onChange={(v) => patchList({ lines: v })} />
          </Show>
        </Show>
      </LRows>
      <AskFirst
        open={!!held()}
        title={t("settingsInline.reach.use", { name: props.name })}
        lead={askedLead(held())}
        ok={askedOk(held())}
        danger
        busy={busy() || answering()}
        why={held() ? why() : ""}
        onCancel={cancel}
        onOk={() => held() && void unbind()}
      />
      <span class="sr" ref={root}>
        {usedByWords(r(), name)}
      </span>
    </LSection>
  );
}
