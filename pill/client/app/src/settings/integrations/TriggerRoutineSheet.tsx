// Settings → Integrations: a new routine from one of an integration's triggers (INTEGRATIONS_UNIFIED_SPEC 7.5; the
// preview's `int-4-sheets.js`, the routine sheet). Its words are the Routines builder's own, so the two read as one.
//
// Name (the trigger's, to start), the trigger itself (fixed, with how it is watched: "Live", or "Checked every 60
// seconds"; never an inbound address), what the agent is told when it wakes, where it runs (the places that can use
// the integration), and an optional script that decides whether each run goes ahead, with what "goes ahead" means (it
// printed something, or it exited with 0). A script waits for the member's approval in Inbox before it ever runs.
//
// Where nothing can use the integration yet, the sheet says only that, and how to change it. Where the hub does not
// run the integration's triggers yet (`triggerRuntime()`), it says that instead and offers no way to create one: a
// routine on an event the record does not keep would be refused, or would never fire. An `on` routine's filter has no profile, so it wakes for every
// profile, and the sheet says so rather than offer a choice the record would drop.

import { Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Field, Sheet, toast } from "../../kit";
import { LChoice, LSwitch, Why } from "../Form";
import { LRow, LRows } from "../DetailParts";
import { plainWords } from "../../shell/refusals";
import { go } from "../../route";
import { TRIGGERS_NOT_LIVE, createdId, integrationRows, routineFromTrigger, triggerRuntime } from "./api";
import type { GoesAhead } from "./api";
import { howSays } from "./catalog";
import type { Entry, ProfileRow, Trigger } from "./types";
import { placesUsing, usePlaces } from "./AccessSheet";
import type { PlaceRef } from "./AccessSheet";
import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

/** What a missing part of the routine says, in order: the first one stops it. */
export function routineMissing(f: { name: string; says: string; check: boolean; script: string }): { field: "name" | "says" | "script"; text: string } | null {
  if (!f.name.trim()) return { field: "name", text: t("settingsInline.triggerRoutineSheet.giveRoutineName") };
  if (!f.says.trim()) return { field: "says", text: t("settingsInline.triggerRoutineSheet.sayWhatAgentShouldDo") };
  if (f.check && !f.script.trim()) return { field: "script", text: t("settingsInline.triggerRoutineSheet.writeCheckTurnOff") };
  return null;
}

/** The toast once it is made: a check waits for the member's approval. */
export const routineMade = (check: boolean): string => (check ? t("settingsInline.triggerRoutineSheet.routineCreatedCheckWaitsApproval") : t("settingsInline.triggerRoutineSheet.routineCreated"));

/** What "Goes ahead when" offers (7.5), each with what it means. */
export const GOES_AHEAD: ReadonlyArray<{ value: GoesAhead; name: string; line: string }> = [
  { value: "output", get name() { return t("settingsInline.triggerRoutineSheet.printsSomething"); }, get line() { return t("settingsInline.triggerRoutineSheet.printingNothingSkipsRunExit"); } },
  { value: "exit_code", get name() { return t("settingsInline.triggerRoutineSheet.exits0"); }, get line() { return t("settingsInline.triggerRoutineSheet.exit1SkipsRunAny"); } },
];

/** What the sheet says while the hub does not record the trigger's events. */
export const notLiveSays = (trigger: string, integration: string): string => t("settingsInline.triggerRoutineSheet.pillCannotStartRoutinesYet", { trigger, integration });

/** The place a routine starts in: the first project that can use it, else Personal & Home. */
export const firstPlace = (can: readonly PlaceRef[]): string => (can.find((p) => p.key !== "home") ?? can[0])?.key ?? "";

export interface TriggerRoutineSheetProps {
  open: boolean;
  onClose: () => void;
  entry: Entry;
  trigger: Trigger;
  profiles: readonly ProfileRow[];
}

export function TriggerRoutineSheet(props: TriggerRoutineSheetProps): JSX.Element {
  const rows = integrationRows();
  const places = usePlaces();
  const can = createMemo(() => placesUsing(places(), rows.policies(), props.entry.id, props.profiles));

  const [name, setName] = createSignal("");
  const [says, setSays] = createSignal("");
  const [where, setWhere] = createSignal("");
  const [check, setCheck] = createSignal(false);
  const [goes, setGoes] = createSignal<GoesAhead>("output");
  const [script, setScript] = createSignal("");
  const [miss, setMiss] = createSignal<ReturnType<typeof routineMissing>>(null);
  const [why, setWhy] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let nameEl: HTMLInputElement | HTMLTextAreaElement | undefined;
  let saysEl: HTMLInputElement | HTMLTextAreaElement | undefined;
  let scriptEl: HTMLInputElement | HTMLTextAreaElement | undefined;

  // Each opening starts from the trigger's own name and the first place that can use it.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setName(props.trigger.name);
      setSays("");
      setWhere(firstPlace(can()));
      setCheck(false);
      setGoes("output");
      setScript("");
      setMiss(null);
      setWhy("");
    },
  );

  const at = () => can().find((p) => p.key === where()) ?? can()[0];

  const create = async () => {
    if (busy()) return;
    const m = routineMissing({ name: name(), says: says(), check: check(), script: script() });
    setMiss(m);
    setWhy("");
    if (m) {
      const el = m.field === "name" ? nameEl : m.field === "says" ? saysEl : scriptEl;
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "nearest" });
      return;
    }
    const pl = at();
    const project = pl && pl.place.kind === "project" ? pl.place.project : undefined;
    const named = name().trim();
    setBusy(true);
    const a = await routineFromTrigger({
      integration: props.entry.id,
      trigger: props.trigger.id,
      name: named,
      project,
      text: says().trim(),
      script: check() ? script() : undefined,
      goesAhead: goes(),
    });
    setBusy(false);
    if (!a.ok) return void setWhy(a.reason === TRIGGERS_NOT_LIVE ? notLiveSays(props.trigger.name, props.entry.name) : plainWords(a.reason, t("settingsInline.triggerRoutineSheet.notCreated")) || t("settingsInline.triggerRoutineSheet.notCreated"));
    const made = routineMade(check());
    // View routine opens it among the routines of the place it runs in, where the answer names the new row.
    const id = createdId(a.output);
    props.onClose();
    toast({ text: made, subtitle: named, actions: id ? [{ label: t("settingsInline.triggerRoutineSheet.viewRoutine"), run: () => go({ project: project ?? null, screen: { kind: "runs", id } }) }] : undefined });
  };

  return (
    <Show
      when={triggerRuntime() && can().length}
      fallback={
        <Sheet open={props.open} title={t("settingsInline.triggerRoutineSheet.newRoutine")} onClose={props.onClose} class="um-int-sheet" foot={<Btn onClick={() => props.onClose()}>{t("settingsInline.setupSheet.close")}</Btn>}>
          <p class="um-int-say">{triggerRuntime() ? t("settingsInline.triggerRoutineSheet.nothingCanUseYetGive", { name: props.entry.name }) : notLiveSays(props.trigger.name, props.entry.name)}</p>
        </Sheet>
      }
    >
      <Sheet
        open={props.open}
        title={t("settingsInline.triggerRoutineSheet.newRoutine")}
        onClose={props.onClose}
        class="um-int-sheet"
        initialFocus=".um-int-says textarea"
        foot={
          <>
            <Btn onClick={() => props.onClose()}>{t("settingsInline.form.cancel")}</Btn>
            <Btn kind="pri" aria-busy={busy() ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => void create()}>
              {busy() ? t("settingsInline.triggerRoutineSheet.creating") : t("settingsInline.detail.createRoutine2")}
            </Btn>
          </>
        }
      >
        <div class="um-int-setup">
          <div class="um-int-group">
            <Field label={t("settingsInline.devices.name")} value={name()} onInput={setName} error={miss()?.field === "name" ? miss()!.text : undefined} ref={(el) => (nameEl = el)} />
            <div class="um-int-f">
              <span class="um-int-k">{t("settingsInline.triggerRoutineSheet.trigger")}</span>
              <p class="um-int-v">{t("settingsInline.triggerRoutineSheet.on", { name: props.trigger.name, name2: props.entry.name })}</p>
              <p class="u-field-h">{howSays(props.trigger)}</p>
            </div>
            <div class="um-int-says">
              <Field
                label={t("settingsInline.triggerRoutineSheet.says")}
                multiline
                value={says()}
                onInput={setSays}
                placeholder={t("settingsInline.triggerRoutineSheet.lookIntoTellMeWhat")}
                hint={t("settingsInline.triggerRoutineSheet.whatAgentToldWhenWakes")}
                error={miss()?.field === "says" ? miss()!.text : undefined}
                ref={(el) => (saysEl = el)}
              />
            </div>
          </div>
          <LRows label={t("settingsInline.triggerRoutineSheet.whereRuns")}>
            <Show when={can().length > 1} fallback={<LRow find="Runs in" name={t("settingsInline.triggerRoutineSheet.runs")} value={can()[0]?.name ?? ""} />}>
              <LChoice find="Runs in" name={t("settingsInline.triggerRoutineSheet.runs")} value={at()?.key ?? ""} options={can().map((p) => ({ value: p.key, name: p.name }))} onChange={(v) => (setWhere(v), true)} />
            </Show>
            <Show when={props.profiles.length > 1}>
              <LRow find="Profile" name={t("settingsInline.accessRequestCard.profile")} line={t("settingsInline.triggerRoutineSheet.routineWakesEveryProfile")} value={t("settingsInline.accessRequestCard.everyProfile")} />
            </Show>
            <LSwitch find="Check before each run" name={t("settingsInline.triggerRoutineSheet.checkBeforeEachRun")} line={t("settingsInline.triggerRoutineSheet.scriptDecidesWhetherRunGoes")} checked={check()} onChange={(on) => (setCheck(on), true)} />
          </LRows>
          <Show when={check()}>
            <div class="um-int-group">
              <Field
                label={t("settingsInline.triggerRoutineSheet.script")}
                mono
                multiline
                value={script()}
                onInput={setScript}
                placeholder="#!/usr/bin/env bash"
                hint={t("settingsInline.triggerRoutineSheet.shownWordWordWhenApproved")}
                error={miss()?.field === "script" ? miss()!.text : undefined}
                ref={(el) => (scriptEl = el)}
              />
            </div>
            <LRows label={t("settingsInline.triggerRoutineSheet.goesAheadWhen")}>
              <LChoice
                find="Goes ahead when" name={t("settingsInline.triggerRoutineSheet.goesAheadWhen")}
                line={GOES_AHEAD.find((g) => g.value === goes())?.line}
                value={goes()}
                options={GOES_AHEAD.map((g) => ({ value: g.value, name: g.name }))}
                onChange={(v) => (setGoes(v as GoesAhead), true)}
              />
            </LRows>
          </Show>
          <Why why={why()} />
        </div>
      </Sheet>
    </Show>
  );
}
