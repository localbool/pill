// The tour, and the two steps that bracket the setup work: the welcome and its five ideas (played out in a sample
// workspace beside them), naming the assistant (the workspace's real name, `workspace.name_assistant`), and Ready (the
// workspace's real assistant, harnesses, devices and pill.link).

import { For, Show, createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { harnessName, str } from "../ui";
import { BEATS, BEAT_COUNT, DIAL, FACTS, PLUGS, RUNS_ON, factWords } from "./data";
import { and, freshTour } from "./state";
import { progress, setProgress } from "./live";
import type { Setup } from "./live";
import { act, sending } from "./tour";
import { Go, I, Lab, Lanes, Pane, Seg, narrow, openOnboarding, upTo } from "./parts";
import { ModeBand } from "./ModeBand";
import { resetTour } from "./tour";
import { closeOnboarding, sealedBefore } from "./host";
import { draft, nameState, nameWhy, saveName, setDraft, setNameState } from "./name";
import { AssistantAvatar, AssistantPicturePlaceholder, useAssistantPictureEdit } from "../assistant/AssistantAvatar";
import { Seal } from "../kit/Seal";
import { REVIEW, plays, sampleReady } from "../kit/pieces";
import { useSettings } from "../settings/state";
import { generalDrawn } from "../settings/find";
import { paletteFor } from "../appearance/palettes";
import { appearanceOffered, synced } from "../appearance/store";
import { settingsAt } from "../route";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";

// ------------------------------------------------------------ the welcome

const TOC = BEATS.map((b, i) => [b, i + 1] as const);
const FACT_CHIPS = FACTS.map((_, i) => i);
const PLUG_CHIPS = Object.entries(PLUGS);

export function Welcome(): JSX.Element {
  return (
    <Pane
      h={t("onboarding.welcome")}
      lede={t("onboarding.tour.lede")}
      acts={
        <>
          <Go step="how" beat={1} class="onb-btn pri">
            {t("onboarding.tour.see")}
          </Go>
          <Go step="assistant" class="onb-btn q">
            {t("onboarding.tour.skip")}
          </Go>
        </>
      }
      after={
        <Go step="agent" class="onb-lk u">
          {t("onboarding.tour.letAgent")}
        </Go>
      }
    >
      <div class="onb-try">
        <Lab id="onb-l-ideas">{t("onboarding.tour.five")}</Lab>
        <ol class="onb-toc" aria-labelledby="onb-l-ideas">
          <For each={TOC}>
            {(b) => (
              <li>
                <Go step="how" beat={b[1]}>
                  <span class="num">{b[1]}</span>
                  <span>{b[0].h}</span>
                </Go>
              </li>
            )}
          </For>
        </ol>
      </div>
    </Pane>
  );
}

// ------------------------------------------------------------ the five ideas

function Try(props: { n: number }): JSX.Element {
  const tour = () => progress().tour;
  return (
    <>
      <Show when={props.n === 1}>
        <div class="onb-try">
          <Lab id="onb-l-fact">{t("onboarding.tour.tellHive")}</Lab>
          <div class="onb-chips" role="group" aria-labelledby="onb-l-fact">
            <For each={FACT_CHIPS}>
              {(f) => {
                const told = () => tour().facts.includes(f);
                return (
                  <button type="button" class="onb-chip" aria-disabled={told() ? "true" : undefined} onClick={() => !told() && act.fact(f)}>
                    <Show when={told()}>
                      <I i="i-check" s />
                    </Show>
                    {factWords(f)}
                  </button>
                );
              }}
            </For>
          </div>
        </div>
      </Show>
      <Show when={props.n === 2}>
        <Beat2 />
      </Show>
      <Show when={props.n === 3}>
        <div class="onb-try">
          <Seg label={t("onboarding.tour.place")} value={tour().place} options={[["home", t("common.home")], ["project", t("onboarding.tour.aProject")]]} onPick={(v) => act.place(v as "home" | "project")} />
          <p class="onb-note">{tour().place === "home" ? t("onboarding.tour.pressAtModel") : t("onboarding.tour.pressAtRole")}</p>
        </div>
      </Show>
      <Show when={props.n === 4}>
        <div class="onb-try g">
          <div>
            <Lab id="onb-l-hive">{t("onboarding.tour.runsOn", { role: "Hive" })}</Lab>
            <Seg label={t("onboarding.tour.runsOn", { role: "Hive" })} value={tour().runsOn.hive} options={RUNS_ON} onPick={(v) => act.runs("hive", v)} />
          </div>
          <div>
            <Lab id="onb-l-wh">{t("onboarding.tour.runsOn", { role: "Workhorse" })}</Lab>
            <Seg label={t("onboarding.tour.runsOn", { role: "Workhorse" })} value={tour().runsOn.workhorse} options={RUNS_ON} onPick={(v) => act.runs("workhorse", v)} />
          </div>
        </div>
        <p class="onb-note">{t("onboarding.tour.addRole")}</p>
      </Show>
      <Show when={props.n === 5}>
        <div class="onb-try">
          <Lab id="onb-l-plug">{t("onboarding.tour.askFor")}</Lab>
          <div class="onb-chips" role="group" aria-labelledby="onb-l-plug">
            <For each={PLUG_CHIPS}>
              {([id, p]) => {
                const on = () => tour().plugged.includes(id);
                const drafting = () => tour().plug === id && !sending();
                return (
                  <button type="button" class="onb-chip" data-plug={id} aria-disabled={on() ? "true" : undefined} aria-pressed={on() ? undefined : drafting() ? "true" : "false"} onClick={() => !on() && act.plug(id)}>
                    <I i={on() ? "i-check" : p.icon} s />
                    {p.label}
                  </button>
                );
              }}
            </For>
          </div>
          <p class="onb-note">{tour().plug && !sending() ? t("onboarding.tour.draftYours") : t("onboarding.tour.pickOne")}</p>
        </div>
      </Show>
    </>
  );
}

function Beat2(): JSX.Element {
  const tour = () => progress().tour;
  // A phone shows the list of discussions first; a wider screen opens one beside the list.
  const disc = () => (narrow() ? "list" : tour().b2 !== "needs" && tour().b2 !== "list" ? tour().b2 : "booking");
  const needs = () => tour().b2 === "needs";
  return (
    <>
      <div class="onb-try">
        <Seg label={t("onboarding.tour.place")} value={needs() ? "needs" : "discs"} options={[["needs", t("common.inbox")], ["discs", t("common.discussions")]]} onPick={(v) => act.b2(v === "needs" ? "needs" : disc())} />
      </div>
      <Show when={needs()} fallback={<p class="onb-note">{t("onboarding.tour.bothRun")}</p>}>
        <div class="onb-try">
          <Lab id="onb-l-dial">{t("onboarding.tour.dialLabel")}</Lab>
          <SegmentedControl class="onb-opts" orientation="vertical" aria-labelledby="onb-l-dial" value={tour().dial} onValueChange={(v: string | null) => v && act.dial(v)}>
            <For each={DIAL}>
              {(d) => (
                <SegmentedControlItem value={d[0]}>
                  <I i="i-check" s />
                  <span>{t(d[1])}</span>
                </SegmentedControlItem>
              )}
            </For>
          </SegmentedControl>
          <p class="onb-note">{t("onboarding.tour.always")}</p>
        </div>
      </Show>
    </>
  );
}

export function BeatStep(props: { n: number }): JSX.Element {
  const b = () => BEATS[props.n - 1]!;
  // Reaching the last idea is the tour done.
  createEffect(
    () => props.n,
    (n) => {
      if (n === BEAT_COUNT && !progress().tourDone) setProgress((p) => ({ ...p, tourDone: true }));
    },
  );
  return (
    <Pane
      h={b().h}
      lede={b().lede}
      band={narrow() ? undefined : <Lanes states={upTo(props.n)} label={t("onboarding.ideaN", { n: props.n, of: BEAT_COUNT })} />}
      acts={
        <>
          <Show
            when={props.n < BEAT_COUNT}
            fallback={
              <Go step="assistant" class="onb-btn pri">
                {t("onboarding.setUp")}
              </Go>
            }
          >
            <Go step="how" beat={props.n + 1} class="onb-btn pri">
              {t("common.next")}
            </Go>
          </Show>
          <Go step={props.n > 1 ? "how" : "welcome"} beat={props.n > 1 ? props.n - 1 : undefined} class="onb-btn q">
            {t("common.back")}
          </Go>
        </>
      }
    >
      <Try n={props.n} />
    </Pane>
  );
}

// ------------------------------------------------------------ naming the assistant

export function AssistantStep(props: { s: Setup }): JSX.Element {
  const settings = useSettings();
  const current = () => props.s.name();
  const value = () => draft() ?? current();
  // The typed name leaves the field only once the workspace carries it.
  createEffect(
    () => nameState() === "saved" && draft() !== null && draft()!.trim() === current(),
    (synced) => void (synced && setDraft(null)),
  );
  const edit = (v: string) => {
    setDraft(v);
    if (nameState() !== "saving") setNameState("idle");
  };
  const next = async () => {
    if (!(await saveName())) return;
    setProgress((p) => ({ ...p, nameDone: true }));
    openOnboarding("harnesses");
  };
  return (
    <Pane
      h={t("onboarding.name.title")}
      lede={t("onboarding.name.ledeLong")}
      band={<ModeBand agent={false} />}
      acts={
        <>
          <button type="button" class="onb-btn pri" onClick={() => void next()}>
            {t("common.continue")}
          </button>
          <button
            type="button"
            class="onb-btn q"
            onClick={() => {
              setProgress((p) => ({ ...p, skipped: { ...p.skipped, assistant: true } }));
              openOnboarding("harnesses");
            }}
          >
            {t("onboarding.skip")}
          </button>
        </>
      }
    >
      {/* Only for a hub that keeps an assistant's picture (its record names the setting): an older one never offers it. */}
      <Show when={generalDrawn(settings() ?? []).assistantPicture}>
        <AssistantPicturePick s={props.s} />
      </Show>
      <form
        class="onb-try onb-name"
        onSubmit={(e) => {
          e.preventDefault();
          void saveName().then((ok) => ok && setProgress((p) => ({ ...p, nameDone: true })));
        }}
      >
        <div class="onb-field">
          <label class="onb-lab" for="onb-name">
            {t("common.name")}
          </label>
          <input
            class="onb-in"
            id="onb-name"
            type="text"
            value={value()}
            maxlength={40}
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            autocapitalize="off"
            aria-describedby="onb-name-s"
            aria-invalid={nameState() === "failed" ? "true" : undefined}
            onInput={(e) => edit(e.currentTarget.value)}
            onBlur={() => void saveName()}
          />
          <p class={{ "onb-status": true, "onb-fault": nameState() === "failed", bad: nameState() === "failed" }} id="onb-name-s" role="status">
            {nameState() === "saved" ? t("common.saved") : nameState() === "failed" ? nameWhy() : ""}
          </p>
        </div>
      </form>
    </Pane>
  );
}

/**
 * The assistant's picture, beside its name: optional, none by default, and never in the way of Continue or Skip. A
 * circle (the picture, or a quiet one with none), then Add picture or Change, and Remove while one is set. Removed,
 * the keyboard is left on Add picture, never on the page.
 */
function AssistantPicturePick(props: { s: Setup }): JSX.Element {
  const edit = useAssistantPictureEdit();
  const set = () => !!props.s.picture();
  let add: HTMLButtonElement | undefined;
  const remove = async () => {
    if (edit.busy()) return;
    if (await edit.remove()) add?.focus({ preventScroll: true });
  };
  return (
    <div class="onb-try onb-pic" role="group" aria-labelledby="onb-pic-l" aria-busy={edit.busy() ? "true" : undefined}>
      <AssistantAvatar size={56} at={props.s.picture()} fallback={<AssistantPicturePlaceholder size={56} />} />
      <div class="onb-pic-t">
        <span class="onb-lab" id="onb-pic-l">
          {t("onboarding.name.picture")} <span class="onb-opt">{t("onboarding.name.optional")}</span>
        </span>
        <div class="onb-pic-a">
          <button
            type="button"
            class="onb-btn sm"
            ref={(el) => (add = el)}
            aria-label={set() ? t("onboarding.name.changePictureLabel") : t("onboarding.name.addPictureLabel")}
            aria-disabled={edit.busy() ? "true" : undefined}
            onClick={() => !edit.busy() && edit.choose()}
          >
            {set() ? t("common.change") : t("onboarding.name.addPicture")}
          </button>
          <Show when={set()}>
            <button type="button" class="onb-btn sm q" aria-label={t("onboarding.name.removePictureLabel")} aria-disabled={edit.busy() ? "true" : undefined} onClick={() => void remove()}>
              {t("common.remove")}
            </button>
          </Show>
          {edit.input()}
        </div>
        <Show when={edit.why()}>
          <p class="onb-status onb-fault" role="alert">
            {edit.why()}
          </p>
        </Show>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Ready

export function ReadyStep(props: { s: Setup }): JSX.Element {
  const s = props.s;
  const seal = () => {
    const still = sealedBefore();
    return (
      <Seal class="lg" still={still} words={() => [...document.querySelectorAll(".onb-pane :is(.onb-h, .onb-lede, .onb-try)")]}>
        <img class="wmk-cap" src="/favicon.svg" alt="" width="34" height="34" />
      </Seal>
    );
  };
  const named = () => s.named();
  const harnesses = () => s.ready().map((h) => harnessName(str(h.name)));
  const others = () => s.others().map((d) => str(d.name) || t("onboarding.aDevice"));
  const phones = () => s.phones().length > 0;
  const all = () => (REVIEW && sampleReady()) || (named() && harnesses().length > 0 && phones());
  const relayOn = () => s.conn().relayOn;
  const Row = (r: { k: string; v: string; to: "assistant" | "harnesses" | "devices"; text: string; aria: string }) => (
    <div>
      <dt>{r.k}</dt>
      <dd>{r.v}</dd>
      <dd>
        <Go step={r.to} class="onb-lk" label={r.aria}>
          {r.text}
        </Go>
      </dd>
    </div>
  );
  return (
    <Pane
      seal={all() && plays("seal") ? seal : undefined}
      h={all() ? t("onboarding.ready.set") : t("onboarding.ready.when")}
      lede={all() ? t("onboarding.ready.setLede") : t("onboarding.ready.whenLede")}
      acts={
        <>
          <button type="button" class="onb-btn pri onb-start" onClick={() => void closeOnboarding({ project: null, screen: { kind: "none" } })}>
            {t("common.start")}
          </button>
          <button
            type="button"
            class="onb-btn q"
            onClick={() => {
              // The sample workspace starts as it was the first time: no fact told, no ask answered, nothing plugged in.
              resetTour();
              setProgress((p) => ({ ...p, tour: freshTour() }));
              openOnboarding("how", 1);
            }}
          >
            {t("onboarding.ready.tour")}
          </button>
        </>
      }
      after={
        all() ? undefined : (
          <Go step="agent" class="onb-lk u">
            {t("onboarding.ready.rest")}
          </Go>
        )
      }
    >
      <div class="onb-try">
        <dl class="onb-kv">
          <Row k={t("common.assistant")} v={s.name()} to="assistant" text={t("common.rename")} aria={t("onboarding.ready.renameLabel")} />
          <Row k={t("common.harnesses")} v={and(harnesses()) || t("onboarding.ready.noneYet")} to="harnesses" text={harnesses().length ? t("common.change") : t("onboarding.step.connect")} aria={harnesses().length ? t("onboarding.ready.changeHarnesses") : t("onboarding.check.harness")} />
          <Row k={t("onboarding.step.devices")} v={and([t("onboarding.phone.thisComputer"), ...others()])} to="devices" text={phones() ? t("common.change") : t("onboarding.ready.addPhone")} aria={phones() ? t("onboarding.ready.changeDevices") : t("onboarding.ready.addPhone")} />
          <Row k="pill.link" v={relayOn() ? s.relay().word : t("onboarding.ready.off")} to="devices" text={relayOn() ? t("common.change") : t("onboarding.ready.turnOn")} aria={relayOn() ? t("onboarding.ready.changeRelay") : t("onboarding.move.relayOn")} />
          <Show when={appearanceOffered() === true}>
            <div>
              <dt>{t("onboarding.ready.appearance")}</dt>
              <dd>{paletteFor(synced()).name}</dd>
              <dd>
                <button type="button" class="onb-lk" aria-label={t("onboarding.ready.changeAppearance")} onClick={() => void closeOnboarding(settingsAt("appearance"))}>
                  {t("common.change")}
                </button>
              </dd>
            </div>
          </Show>
        </dl>
      </div>
    </Pane>
  );
}
