// A proposal edited in place (Interactive Asks, slice 2; spec Pillar 2): what an agent proposes is drawn as fields the
// member changes before confirming, never sent back to the agent first. A `text` part that starts filled (`initial`) is
// one growing field; a `change` part's proposal (a rule's words, a new outcome, a role made or changed, a routine's words
// and model, a new project) is a column of labelled fields, each one of `ProposalPatch`'s: never an id, a scope, nor a
// routine's program, which stays read only beneath. Changed, the part says "Edited" with Reset beside it; confirming
// sends the edit first (`askEditSend.ts`). A whole project's setup has its own editor (`ProjectSetupEditor.tsx`), and a
// rule or a role one of the record's own asks proposes its own card, read and edited in one place (`ProposalCard.tsx`).
//
// Typing here never moves the ask: the ask's keys (A, D, J, K) are left to fields, and Escape leaves the field first.

import { For, Match, Show, Switch, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import { useModel } from "../model";
import { useRow } from "../sync";
import { phone } from "../route";
import { Ic, ProjectIcon, harnessName } from "../ui";
import { shownIcon } from "../craft/capsules";
import { ModelPicker } from "../kit/ModelPicker";
import { pickedSpeed, speedWord } from "../kit/modelPick";
import type { PickValue } from "../kit/modelPick";
import { AtOnceStepper } from "../kit/AtOnceStepper";
import { IconGrid } from "../shell/IconPicker";
import { onPark, useParked } from "../thread/parked";
import { usePickerData } from "../thread/pickerData";
import type { PickerData } from "../thread/pickerData";
import { heldOf, hold } from "./held";
import { editDirty, harnessKept, initialOf, isProjectSetup, keepsBlocks, proposalOf, textEdited, unseenSections } from "./askEdits";
import type { Draft, ModelPick, Proposal, RoleField } from "./askEdits";
import { editorOpened, editsGoing, openEditor, putDraft, resetDraft, shownDraft } from "./askEditSend";
import { CapsuleHead } from "./CapsuleHead";
import { ProjectSetupEditor } from "./ProjectSetupEditor";
import "../design/asks-interactive.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";
import { joinFacts, labelled } from "../i18n/join";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** The field grows with its words to its full height, with no scroll of its own. */
export function fit(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  el.style.overflowY = "hidden";
}

/**
 * A growing field fitted again whenever its width changes (a phone turned, a pane drawn wider, the card beside it): its
 * words wrap anew, and none is ever cut off under its edge. Called as the component is made; what it gives is the ref's.
 */
export function refitted(): (el: HTMLTextAreaElement) => void {
  let seen: ResizeObserver | undefined;
  onCleanup(() => seen?.disconnect());
  return (el) => {
    seen?.disconnect();
    if (typeof ResizeObserver !== "function") return;
    let width = -1;
    // In the next frame: a height set inside the observer's own round is a loop it reports as an error.
    seen = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      requestAnimationFrame(() => el.isConnected && fit(el));
    });
    seen.observe(el);
  };
}

/** Escape in a field leaves it, and goes no further: the ask under it stays where it is. */
export function leaveOnEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  (e.currentTarget as HTMLElement).blur();
}

/** The picker's value as the picker takes it. */
export const pickValue = (v: ModelPick | null): PickValue => ({ model: v?.model ?? null, harness: v?.harness ?? null, effort: v?.effort ?? null, speed: v?.speed ?? null });
/** The picker's choice as a draft keeps it: none when it picked no model. */
export const pickKept = (v: PickValue): ModelPick | null => (v.model ? { model: v.model, harness: v.harness ?? null, effort: v.effort ?? null, ...(pickedSpeed(v.speed) ? { speed: pickedSpeed(v.speed) } : {}) } : null);

/** "Edited", and Reset to put it back as proposed: said once the member changed it. */
export function EditedMark(props: { edited: boolean; dirty: boolean; onReset: () => void; label: string }): JSX.Element {
  return (
    <Show when={props.edited}>
      <span class="aki-ed">
        <span class="aki-tag">{t("asks.out.edited")}</span>
        <Show when={props.dirty}>
          <button type="button" class="lk aki-reset" aria-label={t("asks.prop.resetWhat", { what: props.label })} onClick={() => props.onReset()}>
            {t("asks.prop.reset")}
          </button>
        </Show>
      </span>
    </Show>
  );
}

/** One labelled line of words. `hideLabel`: said to a screen reader alone, where a heading over it says it already. */
export function LineField(props: { id: string; label: string; value: string; onInput: (v: string) => void; disabled?: boolean; placeholder?: string; class?: string; hideLabel?: boolean; describedBy?: string }): JSX.Element {
  return (
    <div class={`aki-f${props.class ? ` ${props.class}` : ""}`}>
      <label class={props.hideLabel ? "aki-l sr" : "aki-l"} for={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        class="aki-in"
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        aria-describedby={props.describedBy}
        autocomplete="off"
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={leaveOnEscape}
      />
    </div>
  );
}

/** Labelled words that grow with what they hold. */
export function AreaField(props: { id: string; label: string; value: string; onInput: (v: string) => void; disabled?: boolean; placeholder?: string; class?: string; hideLabel?: boolean }): JSX.Element {
  let el: HTMLTextAreaElement | undefined;
  const watch = refitted();
  return (
    <div class={`aki-f${props.class ? ` ${props.class}` : ""}`}>
      <label class={props.hideLabel ? "aki-l sr" : "aki-l"} for={props.id}>
        {props.label}
      </label>
      <textarea
        id={props.id}
        ref={(t) => {
          el = t;
          watch(t);
          queueMicrotask(() => el && fit(el));
        }}
        class="aki-in aki-area"
        rows={2}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        onInput={(e) => {
          fit(e.currentTarget);
          props.onInput(e.currentTarget.value);
        }}
        onKeyDown={leaveOnEscape}
      />
    </div>
  );
}

/** What a model's harness is called, for the name its chip is said by: the chip itself shows its mark alone. */
const inHarness = (v: PickValue, r: { harness: string; harnessName?: string } | null): string => (v.model ? r?.harnessName || harnessName(v.harness || r?.harness) : "");

/**
 * A model, labelled, chosen with the unified picker. `clear`: the words of the row that picks none. `allowSpeed` false
 * where the hub takes no speed but Standard (a project's setup a thread proposes): no speed control, none sent.
 * `hideLabel`: no word over the chip, whose own name says it to a screen reader ("Model: Default model").
 */
export function ModelField(props: { hideLabel?: boolean; label: string; value: ModelPick | null; onChange: (v: ModelPick | null) => void; data: PickerData; clear?: string; none?: string; disabled?: boolean; allowSpeed?: boolean }): JSX.Element {
  return (
    <div class="aki-f aki-f-model">
      <Show when={!props.hideLabel}>
        <span class="aki-l">{props.label}</span>
      </Show>
      <ModelPicker
        rows={props.data.baseRows}
        ready={props.data.ready}
        index={props.data.index}
        favs={props.data.favs}
        iconOf={props.data.iconOf}
        value={pickValue(props.value)}
        none={props.none ?? props.clear ?? t("asks.w.chooseModel")}
        clear={props.clear}
        disabled={props.disabled}
        label={(v, r) => labelled(props.label, joinFacts([v.model ? (r ? (r.name ?? r.model) : v.model) : (props.clear ?? props.none ?? t("asks.w.chooseModel")), inHarness(v, r), v.model && v.effort ? v.effort : "", props.allowSpeed !== false && v.model ? speedWord(v.speed) : ""].filter(Boolean)))}
        allowSpeed={props.allowSpeed}
        onChange={(v) => props.onChange(pickKept(v))}
      />
    </div>
  );
}

/** How many run at once, labelled: none is no limit. */
export function AtOnceField(props: { label: string; role: string; value: number | null; onChange: (n: number | null) => void; disabled?: boolean; floor?: 1 }): JSX.Element {
  return (
    <div class="aki-f aki-f-n" role="group" aria-label={labelled(props.role, props.label)}>
      <AtOnceStepper label={props.role} value={props.value} disabled={props.disabled} floor={props.floor} onChange={(n) => props.onChange(n)} />
    </div>
  );
}

/** A project's icon, and its picker: a popover under the tile, a sheet titled "Icon" on the phone. */
export function IconChoice(props: { name: string; value: Row | null; onChange: (icon: Row | null) => void; disabled?: boolean }): JSX.Element {
  const icon = () => shownIcon(props.value);
  const [open, setOpen] = createSignal(false);
  onPark(useParked(), () => setOpen(false));
  return (
    <Popover open={open()} onOpenChange={(o: boolean) => setOpen(o)} modal={phone() ? true : "trap-focus"} presentation={phone() ? "sheet" : "popover"}>
      <PopoverTrigger class="aki-icon" aria-label={t("asks.prop.chooseIcon")} title={t("asks.prop.chooseIcon")} aria-haspopup="dialog" disabled={props.disabled}>
        <Show when={icon()?.kind === "glyph" || icon()?.kind === "picture"} fallback={<span class="aki-ltr" aria-hidden="true">{([...props.name.trim()][0] ?? "?").toUpperCase()}</span>}>
          <ProjectIcon name={props.name} icon={icon()} class="aki-gl" />
        </Show>
      </PopoverTrigger>
      <PopoverContent
        class={phone() ? "np-ik np-ik-sheet u-on-panel u-kit" : "np-ik u-on-float u-kit"}
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        initialFocus={'.ikc[aria-pressed="true"]'}
        aria-label={t("asks.prop.icon")}
      >
        <Show when={phone()}>
          <div class="np-ik-h">
            <h2>{t("asks.prop.icon")}</h2>
            <PopoverClose class="u-ib" aria-label={t("asks.w.close")} title={t("asks.w.close")}>
              <Ic i="i-x" class="u-ic" />
            </PopoverClose>
          </div>
        </Show>
        <Show when={open()}>
          <div class="np-ik-b">
            <IconGrid
              name={props.name}
              value={props.value}
              onChange={(v) => {
                props.onChange(v);
                setOpen(false);
              }}
            />
          </div>
        </Show>
      </PopoverContent>
    </Popover>
  );
}

// ── A `text` part that starts filled (`initial`) ────────────────────────────────────────────────────────────────

/**
 * The proposal a `text` part starts filled with, to edit in place: the member's words are its answer. Changed, it says
 * "Edited", and Reset puts the proposal back.
 */
export function ProposalText(props: { ask: string; part: Row; id: string; disabled?: boolean; label?: string }): JSX.Element {
  const pid = () => str(props.part.id);
  const words = () => heldOf(props.ask, pid()).words;
  const value = () => words() ?? initialOf(props.part);
  const edited = () => textEdited(props.part, words());
  const spec = () => (props.part.spec ?? {}) as Row;
  const placeholder = () => str(spec().placeholder) || undefined;
  /** Words on one line, as the part asks: a line field, never three rows for a one-line proposal. */
  const multiline = () => !!spec().multiline;
  const off = () => !!props.disabled || editsGoing(props.ask, pid());
  let el: HTMLTextAreaElement | HTMLInputElement | undefined;
  const watch = refitted();
  const typed = (v: string) => hold(props.ask, pid(), { words: v === initialOf(props.part) ? undefined : v, why: "" });
  return (
    <div class="aki-prop" data-edited={edited() ? "" : undefined}>
      <div class="aki-prop-h">
        <span class="aki-l">{props.label ?? t("asks.prop.name")}</span>
        <EditedMark
          edited={edited()}
          dirty={edited()}
          label={props.label ?? "proposal"}
          onReset={() => {
            hold(props.ask, pid(), { words: undefined, why: "" });
            if (el) {
              el.value = initialOf(props.part);
              if (el instanceof HTMLTextAreaElement) fit(el);
            }
          }}
        />
      </div>
      <label class="sr" for={props.id}>
        {props.label ?? t("asks.prop.name")}
      </label>
      <Show
        when={multiline()}
        fallback={
          <input
            id={props.id}
            ref={(t) => (el = t)}
            class="aki-in aki-prop-l"
            type="text"
            value={value()}
            placeholder={placeholder()}
            disabled={off()}
            autocomplete="off"
            onInput={(e) => typed(e.currentTarget.value)}
            onKeyDown={leaveOnEscape}
          />
        }
      >
        <textarea
          id={props.id}
          ref={(t) => {
            el = t;
            watch(t);
            queueMicrotask(() => el instanceof HTMLTextAreaElement && fit(el));
          }}
          class="aki-in aki-area aki-prop-t"
          rows={3}
          value={value()}
          placeholder={placeholder()}
          disabled={off()}
          onInput={(e) => {
            fit(e.currentTarget);
            typed(e.currentTarget.value);
          }}
          onKeyDown={leaveOnEscape}
        />
      </Show>
    </div>
  );
}

// ── A `change` part's proposal ──────────────────────────────────────────────────────────────────────────────────

/** Whether a part's proposal is edited in place here: a `change` part whose proposal `ProposalPatch` edits. */
export function editsInPlace(part: Row | null | undefined): boolean {
  return !!part && !part.answer && proposalOf(part) !== null;
}

/**
 * Whether a proposal is drawn as its fields now: a whole project's setup always (that is what it asks), any other once
 * the member opened it (Edit) or holds an edit of it, or the hub kept one (`edited_by_member`). Until then it reads as
 * the record drew it, with Edit under it.
 */
export function editorShown(ask: string, part: Row | null | undefined): boolean {
  if (!part || !editsInPlace(part)) return false;
  const pid = str(part.id);
  return isProjectSetup(part) || !!part.edited_by_member || !!heldOf(ask, pid).edit || editorOpened(ask, pid);
}

/**
 * The proposal of a `change` part, as fields to edit; a whole project's setup in its own editor. `live` false (an
 * answered part, a part read while its answer is on its way): drawn as it stands, not edited.
 */
export function ProposalEditor(props: { ask: string; part: Row; id: string; disabled?: boolean }): JSX.Element {
  const proposal = () => proposalOf(props.part);
  /** Held still while the answer, and the edit before it, are on their way, wherever that answer was sent from. */
  const off = () => !!props.disabled || editsGoing(props.ask, str(props.part.id));
  const name = () => proposalName(props.part);
  return (
    <Show when={proposal()}>
      {(p) => (
        <Show
          when={editorShown(props.ask, props.part)}
          fallback={
            <p class="acts aki-alt">
              <button
                type="button"
                class="lk aki-edit"
                aria-label={t("asks.editWhat", { what: name() })}
                disabled={off()}
                onClick={() => openFields(props.ask, str(props.part.id), props.id)}
              >
                {t("asks.w.edit")}
              </button>
            </p>
          }
        >
          <Show when={!isProjectSetup(props.part)} fallback={<ProjectSetupEditor ask={props.ask} part={props.part} id={props.id} disabled={off()} />}>
            <ChangeEditor ask={props.ask} part={props.part} id={props.id} proposal={p()} disabled={off()} />
          </Show>
        </Show>
      )}
    </Show>
  );
}

/** What the editor of each kind of change calls its proposal: said in Reset's name and the editor's own. */
const NAMES = { rule: "asks.prop.n.rule", outcome: "asks.prop.n.outcome", role: "asks.prop.n.role", routine: "asks.prop.n.routine", project_create: "asks.prop.n.project" } as const;

/** What a part's proposal is called, in Edit's and Reset's names. */
export const proposalName = (part: Row): string => {
  const kind = proposalOf(part)?.kind;
  return kind && kind in NAMES ? t(NAMES[kind as keyof typeof NAMES]) : t("asks.prop.n.any");
};

/**
 * Opens a part's fields (`id`: the element they are drawn in) and puts the keyboard in the first: words, a count, or a
 * model's chip, which takes no words. With none of those, on its first button: the focus is never lost with Edit.
 */
export function openFields(ask: string, part: string, id: string): void {
  openEditor(ask, part);
  const find = (what: string) => document.querySelector<HTMLElement>(`#${CSS.escape(id)} ${what}`);
  queueMicrotask(() => (find(":is(input, textarea, .aki-f-model button)") ?? find("button"))?.focus());
}

/** A rule's words, or a role's fields, as the member edits them: only those the proposal says. */
export function RuleFields(props: { ask: string; part: Row; proposal: Extract<Proposal, { kind: "rule" }>; id: string; disabled?: boolean }): JSX.Element {
  const d = () => shownDraft(props.ask, props.part, props.proposal) as Extract<Draft, { kind: "rule" }>;
  return <AreaField id={`${props.id}-text`} label={t("asks.prop.rule")} hideLabel value={d().text} disabled={props.disabled} onInput={(v) => putDraft(props.ask, props.part, props.proposal, (x) => ({ ...x, text: v }) as Draft)} />;
}

/**
 * A role's fields: its name, when to use it, its model and how many at once, one under the other with no label over
 * each. What each is stands in its own name (to a screen reader), its placeholder and its shape. `kept`: the harness the
 * role runs in where its model names none, as the card says it; else read from the role.
 */
export function RoleFields(props: { ask: string; part: Row; proposal: Extract<Proposal, { kind: "role" }>; data: PickerData; id: string; kept?: string | null; disabled?: boolean }): JSX.Element {
  const d = () => shownDraft(props.ask, props.part, props.proposal) as Extract<Draft, { kind: "role" }>;
  const set = (more: Partial<Extract<Draft, { kind: "role" }>>) => putDraft(props.ask, props.part, props.proposal, (x) => ({ ...x, ...more }) as Draft);
  const has = (f: RoleField) => props.proposal.fields.includes(f);
  // A change to a built-in role (Naming threads, Memory): its jobs run at the standard speed, which the hub holds it to,
  // so its model is picked with no speed; with none, its job is off.
  const of = () => ((props.part.spec as Row | undefined)?.of ?? {}) as Row;
  const target = useRow("role", () => str((((of().command ?? {}) as Row).args as Row | undefined)?.role) || null);
  const builtIn = () => !!str(target()?.built_in);
  /** Its model as the picker opens on it: in the harness the role keeps, never the first the catalogue has for it. */
  const model = (): ModelPick | null => {
    const v = d().model;
    return v && !v.harness ? { ...v, harness: props.kept ?? harnessKept(props.part, target()) } : v;
  };
  return (
    <>
      <Show when={has("name")}>
        <LineField id={`${props.id}-name`} label={t("asks.w.name")} hideLabel class="aki-f-name" placeholder={t("asks.prop.roleName")} value={d().name} disabled={props.disabled} onInput={(v) => set({ name: v })} />
      </Show>
      <Show when={has("text")}>
        <AreaField id={`${props.id}-text`} label={t("asks.fact.when")} hideLabel placeholder={t("asks.prop.whenHint")} value={d().text} disabled={props.disabled} onInput={(v) => set({ text: v })} />
      </Show>
      <Show when={has("model") || has("at_once")}>
        <div class="aki-ctl">
          <Show when={has("model")}>
            <ModelField label={t("asks.w.model")} hideLabel value={model()} data={props.data} clear={builtIn() ? t("asks.fact.noModel") : t("asks.fact.defaultModel")} disabled={props.disabled} allowSpeed={!builtIn()} onChange={(v) => set({ model: v })} />
          </Show>
          <Show when={has("at_once")}>
            <AtOnceField label={t("asks.fact.atOnce")} role={d().name || str(target()?.name) || "Role"} value={d().at_once} disabled={props.disabled} onChange={(n) => set({ at_once: n })} />
          </Show>
        </div>
      </Show>
    </>
  );
}

function ChangeEditor(props: { ask: string; part: Row; id: string; proposal: Proposal; disabled?: boolean }): JSX.Element {
  const data = usePickerData(useModel());
  const pid = () => str(props.part.id);
  const d = () => shownDraft(props.ask, props.part, props.proposal);
  const set = (make: (d: Draft) => Draft) => putDraft(props.ask, props.part, props.proposal, make);
  const dirty = () => editDirty(props.part, heldOf(props.ask, pid()).edit);
  const edited = () => dirty() || !!props.part.edited_by_member;
  const name = () => proposalName(props.part);
  const fid = (f: string) => `${props.id}-${f}`;
  return (
    <section class="aki-ed-box" id={props.id} data-kind={props.proposal.kind} data-edited={edited() ? "" : undefined} aria-labelledby={`${props.id}-h`}>
      <div class="aki-prop-h">
        <h3 class="aki-l aki-h" id={`${props.id}-h`}>
          {props.proposal.kind === "rule" ? t("asks.prop.rule") : props.proposal.kind === "outcome" ? t("asks.w.outcome") : props.proposal.kind === "role" ? t("asks.w.role") : props.proposal.kind === "routine" ? t("asks.prop.routine") : t("asks.w.project")}
        </h3>
        <EditedMark edited={edited()} dirty={dirty()} label={name()} onReset={() => resetDraft(props.ask, pid())} />
      </div>
      <Switch>
        <Match when={props.proposal.kind === "rule" && (props.proposal as Extract<Proposal, { kind: "rule" }>)}>
          {(p) => <RuleFields ask={props.ask} part={props.part} proposal={p()} id={props.id} disabled={props.disabled} />}
        </Match>
        <Match when={d().kind === "outcome" && (d() as Extract<Draft, { kind: "outcome" }>)}>
          {(o) => (
            <>
              <LineField id={fid("title")} label={t("asks.prop.title")} value={o().title} disabled={props.disabled} onInput={(v) => set((x) => ({ ...x, title: v }) as Draft)} />
              <AreaField id={fid("statement")} label={t("asks.prop.done")} value={o().statement} disabled={props.disabled} onInput={(v) => set((x) => ({ ...x, statement: v }) as Draft)} />
            </>
          )}
        </Match>
        <Match when={props.proposal.kind === "role" && (props.proposal as Extract<Proposal, { kind: "role" }>)}>
          {(p) => <RoleFields ask={props.ask} part={props.part} proposal={p()} data={data} id={props.id} disabled={props.disabled} />}
        </Match>
        <Match when={d().kind === "routine" && (d() as Extract<Draft, { kind: "routine" }>)}>
          {(r) => (
            <>
              <LineField id={fid("name")} label={t("asks.w.name")} value={r().name} disabled={props.disabled} onInput={(v) => set((x) => ({ ...x, name: v }) as Draft)} />
              <Show when={r().prompt !== null}>
                <AreaField id={fid("prompt")} label={t("asks.prop.does")} value={r().prompt ?? ""} disabled={props.disabled} onInput={(v) => set((x) => ({ ...x, prompt: v }) as Draft)} />
              </Show>
              <Show when={r().modelEditable}>
                <div class="aki-ctl">
                  <ModelField label={t("asks.w.model")} value={r().model} data={data} clear={t("asks.fact.defaultModel")} disabled={props.disabled} onChange={(v) => set((x) => ({ ...x, model: v }) as Draft)} />
                </div>
              </Show>
              <Show when={r().program}>
                <dl class="aki-kv">
                  <div>
                    <dt>{t("asks.prop.program")}</dt>
                    <dd>{t("asks.fact.readOnly")}</dd>
                  </div>
                </dl>
              </Show>
            </>
          )}
        </Match>
        <Match when={d().kind === "project_create" && (d() as Extract<Draft, { kind: "project_create" }>)}>
          {(p) => (
            <>
              <CapsuleHead ask={props.ask} part={pid()} name={p().name} icon={p().icon} disabled={props.disabled} onIcon={(icon) => set((x) => ({ ...x, icon }) as Draft)} />
              <div class="aki-id">
                <IconChoice name={p().name} value={p().icon} disabled={props.disabled} onChange={(icon) => set((x) => ({ ...x, icon }) as Draft)} />
                <LineField id={fid("name")} label={t("asks.w.name")} class="aki-grow" value={p().name} disabled={props.disabled} onInput={(v) => set((x) => ({ ...x, name: v }) as Draft)} />
              </div>
              <div class="aki-ctl">
                <For each={["hive", "workhorse"] as const}>
                  {(k) => (
                    <ModelField
                      label={k === "hive" ? "Hive" : "Workhorse"}
                      value={p()[k]}
                      data={data}
                      none={t("asks.fact.defaultModel")}
                      disabled={props.disabled}
                      onChange={(v) => set((x) => ({ ...x, [k]: v ?? (props.proposal as Extract<Proposal, { kind: "project_create" }>)[k] }) as Draft)}
                    />
                  )}
                </For>
              </div>
            </>
          )}
        </Match>
      </Switch>
    </section>
  );
}

/**
 * Whether a part's own blocks are drawn: always while its proposal reads as the record drew it. Once its fields are
 * shown, still beside a role's or a routine's editor: what the fields don't edit (a role's grants, what it may use or
 * decide, what it picks up, where it runs; a routine's schedule, target and programs) is read there, never confirmed
 * unseen. So does a proposed project's that an older hub would make more of than its fields say (`unseenSections`). A
 * rule's words, an outcome or any other new project say all of it in their fields, and the blocks give way.
 */
export function blocksBeside(ask: string, part: Row | null | undefined): boolean {
  if (!editorShown(ask, part)) return true;
  return keepsBlocks(proposalOf(part)) || unseenSections(part);
}
