// A whole new project, proposed in one ask (`project.propose`): Project (its icon and its name on one line), then Team
// (Hive and Workhorse, each a Pill Pal on its model with how many run at once), and nothing else: the two heads its
// answered record keeps. What the project covers and how it works is settled with its Hive in its Project setup
// discussion, where the yes takes the member (`setupPush.ts`).
//
// Every field is the member's to change before Create project. The edit is held with the part (`held.ts`: `edit`, a
// `SetupDraft`) and sent as one `project_setup` patch before the yes (`askEditSend.ts`); Edited and Reset stand in Project's
// head, so nothing moves as the member types. Asked from a sealed side, the name says under it that the project is open
// work all the same (`NEW_PROJECT_IS_OPEN`).

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useModel } from "../model";
import { RoleBotAvatar } from "../board/RoleBotAvatar";
import { usePickerData } from "../thread/pickerData";
import { heldOf } from "./held";
import { NEW_PROJECT_IS_OPEN, editDirty, pickOf, roleModelOf } from "./askEdits";
import type { Draft, ModelPick, Proposal } from "./askEdits";
import { putDraft, resetDraft, shownDraft } from "./askEditSend";
import { CapsuleHead } from "./CapsuleHead";
import { AtOnceField, EditedMark, IconChoice, LineField, ModelField } from "./ProposalEditor";
import "../design/asks-interactive.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** The two roles every project starts with, and what each is for. */
const TEAM = [
  { key: "hive", name: "Hive", get help() { return t("asks.setup.hive"); }, usual: null },
  { key: "workhorse", name: "Workhorse", get help() { return t("asks.setup.workhorse"); }, usual: 3 },
] as const;

export function ProjectSetupEditor(props: { ask: string; part: Row; id: string; disabled?: boolean }): JSX.Element {
  const data = usePickerData(useModel());
  const pid = () => str(props.part.id);
  const proposal = createMemo((): Extract<Proposal, { kind: "project_setup" }> | null => {
    const of = (props.part.spec as Row | undefined)?.of as Row | undefined;
    return isObj(of?.setup) ? { kind: "project_setup", setup: of!.setup as Row, sealed: !!of!.sealed_origin } : null;
  });
  const setup = (): Row => {
    const p = proposal();
    const d = p ? shownDraft(props.ask, props.part, p) : null;
    return d?.kind === "project_setup" ? d.draft.setup : {};
  };
  const setField = (key: "name" | "icon" | "hive" | "workhorse", value: unknown) => {
    const p = proposal();
    if (p) putDraft(props.ask, props.part, p, (d) => ({ kind: "project_setup", draft: { setup: { ...(d as Extract<Draft, { kind: "project_setup" }>).draft.setup, [key]: value as Row[string] } } }));
  };
  const dirty = () => editDirty(props.part, heldOf(props.ask, pid()).edit);
  const edited = () => dirty() || !!props.part.edited_by_member;
  const name = () => str(setup().name);
  const fid = (f: string) => `${props.id}-${f}`;
  /** A team member: its pal beside its name and what it is for, then its model and how many at once. */
  const teamRow = (x: (typeof TEAM)[number]) => {
    const value = () => (isObj(setup()[x.key]) ? (setup()[x.key] as Row) : null);
    const model = () => pickOf(value()?.model);
    const atOnce = () => {
      const n = value()?.at_once;
      return typeof n === "number" ? n : x.usual;
    };
    const set = (next: { model?: ModelPick | null; at_once?: number | null }) => {
      const m = next.model !== undefined ? next.model : model();
      const n = next.at_once !== undefined ? next.at_once : atOnce();
      const rm = roleModelOf(m);
      // No model picked: the workspace's default, at the role's usual limit.
      if (!rm) return setField(x.key, null);
      const was = value() ?? {};
      const out: Row = { model: rm };
      if (str(was.why)) out.why = str(was.why);
      // No limit is the role's usual: a number set is kept, none left out.
      if (n !== null) out.at_once = n;
      setField(x.key, out);
    };
    return (
      <li class="aki-role" data-role={x.key}>
        <span class="aki-pal" aria-hidden="true">
          <RoleBotAvatar role={x.key} harness={model()?.harness ?? null} size={44} edge />
        </span>
        <div class="aki-role-b" role="group" aria-labelledby={fid(`${x.key}-n`)}>
          <b class="aki-role-n" id={fid(`${x.key}-n`)}>
            {x.name}
          </b>
          <p class="aki-role-h">
            <bdi>{str(value()?.why) || x.help}</bdi>
          </p>
          <div class="aki-ctl">
            <ModelField label={t("asks.w.model")} hideLabel value={model()} data={data} clear={t("asks.fact.defaultModel")} disabled={props.disabled} allowSpeed={false} onChange={(m) => set({ model: m })} />
            {/* The workhorse's limit left out reads back as its usual (3): it has no "No limit" to offer, so 1 is its floor. */}
            <AtOnceField label={t("asks.fact.atOnce")} role={x.name} value={atOnce()} floor={x.usual === null ? undefined : 1} disabled={props.disabled || !model()} onChange={(n) => set({ at_once: n })} />
          </div>
        </div>
      </li>
    );
  };

  return (
    <section class="aki-ps" data-edited={edited() ? "" : undefined} aria-labelledby={fid("h")}>
      <h3 class="sr" id={fid("h")}>
        {t("asks.setup.newProject")}
      </h3>
      <CapsuleHead ask={props.ask} part={pid()} name={name()} icon={isObj(setup().icon) ? (setup().icon as Row) : null} disabled={props.disabled} onIcon={(icon) => setField("icon", icon)} />
      <section class="aki-sec" aria-labelledby={fid("project-h")}>
        <div class="aki-sec-h">
          <h4 class="aki-h" id={fid("project-h")}>
            {t("asks.w.project")}
          </h4>
          <EditedMark edited={edited()} dirty={dirty()} label={t("asks.setup.project")} onReset={() => resetDraft(props.ask, pid())} />
        </div>
        <div class="aki-ps-h">
          <IconChoice name={name()} value={isObj(setup().icon) ? (setup().icon as Row) : null} disabled={props.disabled} onChange={(icon) => setField("icon", icon)} />
          <LineField id={fid("name")} label={t("asks.w.name")} hideLabel placeholder={t("asks.setup.name")} describedBy={proposal()?.sealed ? fid("open") : undefined} value={name()} disabled={props.disabled} onInput={(v) => setField("name", v)} />
          <Show when={proposal()?.sealed}>
            <p class="aki-note" role="note" id={fid("open")}>
              {NEW_PROJECT_IS_OPEN()}
            </p>
          </Show>
        </div>
      </section>

      <section class="aki-sec" aria-labelledby={fid("team-h")}>
        <div class="aki-sec-h">
          <h4 class="aki-h" id={fid("team-h")}>
            {t("asks.setup.team")}
          </h4>
        </div>
        <ul class="aki-roles">
          <For each={TEAM}>{(t) => teamRow(t)}</For>
        </ul>
      </section>
    </section>
  );
}
