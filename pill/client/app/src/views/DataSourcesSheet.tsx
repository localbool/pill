// Data sources (Foundations F2): each Data Contract slot the View declares, what fills it now and what may, from the
// View's own menu. Each slot is a plain heading over one card of sources, picked by their row (a check on the one in
// use, None to leave it empty), its mode by a segmented switch offering only what the source allows and the View
// declares; no contract names, no internal words. Every change goes to the hub (`view_contract.bind` / `.unbind`), which moves the slot's lease on and tells
// the View to read again: the View itself never knows which source answers it.
//
// F3: a read-only connection that could write carries Allow writes on its own row (signed in again at the standard
// level, only on that press); under the card, the integrations that could fill the slot (Connect: signed in read-only,
// for the View's project). Each opens the app's own sign-in sheet (`openSetup`, drawn by the screen's `<SetupHost />`); once it is done
// the slots are read again.

import { For, Show, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";
import { Seg } from "../kit/Field";
import { Btn } from "../kit/Button";
import { openSetup } from "../settings/integrations/launch";
import { Skeleton } from "../kit/States";
import { read } from "../sync";
import { Ic } from "../ui";
import { titleOf, type ViewRow } from "./model";
import { connectAsk, isBound, modeFor, modeWord, modesOffered, refusalWords, slotLabel, slotOf, slotsOf, stepUpAsk, stepUpsOf, type Connectable, type SlotMode, type SourceChoice, type SourceSlot, type StepUp } from "./sources";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

export function DataSourcesSheet(props: { open: boolean; view: ViewRow; onClose: () => void }): JSX.Element {
  const [slots, setSlots] = createSignal<SourceSlot[] | null>(null, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [busy, setBusy] = createSignal<string | null>(null);
  const page = () => props.view.id;

  const load = async () => {
    setWhy("");
    try {
      setSlots(slotsOf(await read("view_contract.bindings_list", { page: page() })));
    } catch (e) {
      setSlots([]);
      setWhy(refusalWords(e));
    }
  };
  onSettled(() => void load());

  /** One slot as the hub answered a change of it, in place of the one shown. */
  const replace = (got: unknown) => {
    const next = slotOf(got);
    if (next) setSlots((all) => (all ?? []).map((s) => (s.slot === next.slot ? next : s)));
  };
  const change = async (key: string, run: () => Promise<unknown>) => {
    setWhy("");
    setBusy(key);
    try {
      replace(await run());
    } catch (e) {
      setWhy(refusalWords(e));
    } finally {
      setBusy(null);
    }
  };
  const bind = (slot: SourceSlot, choice: SourceChoice, mode?: SlotMode) =>
    change(`${slot.slot}:${choice.choice}`, () => read("view_contract.bind", { page: page(), slot: slot.slot, choice: choice.choice, mode: modeFor(slot, choice, mode) }));
  const unbind = (slot: SourceSlot) => change(`${slot.slot}:`, () => read("view_contract.unbind", { page: page(), slot: slot.slot }));
  const current = (slot: SourceSlot) => slot.choices.find((c) => isBound(slot, c)) ?? null;
  // The app's sign-in sheet, over this one: read-only to connect, the standard level only to allow writes.
  const project = () => props.view.project ?? null;
  const connect = (c: Connectable) => openSetup({ ...connectAsk(c, project()), onDone: () => void load() });
  const stepUp = (s: StepUp) => openSetup({ ...stepUpAsk(s, project()), onDone: () => void load() });
  // A slot's sources card: its choices and None, when it has a choice or is bound to something.
  const hasCard = (slot: SourceSlot) => slot.choices.length > 0 || slot.bound !== null;
  // A step-up the hub said of a source that is not one of the choices drawn (its own row there carries it otherwise).
  const orphanStepUps = (slot: SourceSlot) => stepUpsOf(slot).filter((s) => !slot.choices.some((c) => c.stepUp?.integration === s.integration && c.stepUp?.profile === s.profile));

  return (
    <Sheet open={props.open} title={t("views.sources.dataSources")} label={t("views.sources.titled", { title: titleOf(props.view) })} onClose={props.onClose} class="vw-sheet vw-sources">
      <Show when={why()}>
        <p class="vw-why" role="alert">
          {why()}
        </p>
      </Show>
      <Show when={slots()} fallback={<Skeleton lines={4} />}>
        {(all) => (
          <For each={all()}>
            {(slot) => (
              <section class="vw-src" aria-label={slotLabel(slot.slot)}>
                <div class="vw-shead">
                  <h3 class="vw-stitle">{slotLabel(slot.slot)}</h3>
                  <Show when={!slot.bound}>
                    <span class="vw-sneed">{slot.optional ? t("views.sources.optional") : t("views.sources.required")}</span>
                  </Show>
                </div>
                <Show when={hasCard(slot)}>
                  <ul class="u-list vw-ledger vw-card" aria-label={t("views.sources.of", { slot: slotLabel(slot.slot) })}>
                    <For each={slot.choices}>
                      {(c) => (
                        <li class={c.stepUp && slot.declared === "read_write" ? "vw-sitem vw-sitem-act" : "vw-sitem"}>
                          <button
                            type="button"
                            class="vw-lrow vw-pick"
                            aria-current={isBound(slot, c) ? "true" : undefined}
                            disabled={busy() !== null}
                            aria-busy={busy() === `${slot.slot}:${c.choice}` ? "true" : undefined}
                            onClick={() => !isBound(slot, c) && void bind(slot, c)}
                          >
                            <Ic i={c.source === "kept_in_pill" ? "i-box" : "i-plug"} class="u-ic" />
                            <span class="vw-lt">
                              <span class="vw-ln">{c.label}</span>
                              <span class="vw-ls">{modesOffered(slot, c).map(modeWord).join(" / ")}</span>
                            </span>
                            <Show when={isBound(slot, c)}>
                              <span class="vw-le vw-check">
                                <Ic i="i-check" class="u-ic" />
                              </span>
                            </Show>
                          </button>
                          <Show when={slot.declared === "read_write" ? c.stepUp : null}>
                            {(s) => (
                              <Btn class="vw-sact" disabled={busy() !== null} onClick={() => stepUp(s())}>
                                {t("views.sources.allowWrites")}
                              </Btn>
                            )}
                          </Show>
                        </li>
                      )}
                    </For>
                    <Show when={slot.bound && !current(slot) ? slot.bound : null}>
                      {(b) => (
                        <li class="vw-sitem">
                          <div class="vw-lrow vw-unavail-row" aria-current="true">
                            <Ic i="i-warn" class="u-ic" />
                            <span class="vw-lt">
                              {/* `Unavailable` is the hub's own word for a source it no longer finds: said in the app's language. */}
                              <span class="vw-ln">{b().label === "Unavailable" ? t("views.sources.unavailable") : b().label}</span>
                              <span class="vw-ls">{b().label !== "Unavailable" ? t("views.sources.unavailable") : t("views.sources.notAvailable")}</span>
                            </span>
                            <span class="vw-le vw-check">
                              <Ic i="i-check" class="u-ic" />
                            </span>
                          </div>
                        </li>
                      )}
                    </Show>
                    <li class="vw-sitem">
                      <button
                        type="button"
                        class="vw-lrow vw-pick"
                        aria-current={slot.bound ? undefined : "true"}
                        disabled={busy() !== null}
                        aria-busy={busy() === `${slot.slot}:` ? "true" : undefined}
                        onClick={() => slot.bound && void unbind(slot)}
                      >
                        <Ic i="i-minus" class="u-ic" />
                        <span class="vw-lt">
                          <span class="vw-ln">{t("views.about.none")}</span>
                        </span>
                        <Show when={!slot.bound}>
                          <span class="vw-le vw-check">
                            <Ic i="i-check" class="u-ic" />
                          </span>
                        </Show>
                      </button>
                    </li>
                  </ul>
                </Show>
                <Show when={current(slot)}>
                  {(c) => (
                    <Show when={modesOffered(slot, c()).length > 1}>
                      <div class="vw-src-mode">
                        <Seg
                          label={t("views.sources.modeOf", { slot: slotLabel(slot.slot) })}
                          value={slot.bound?.mode ?? "read_only"}
                          options={modesOffered(slot, c()).map((m) => ({ value: m, name: modeWord(m) }))}
                          disabled={busy() !== null}
                          onChange={(m) => void bind(slot, c(), m)}
                        />
                      </div>
                    </Show>
                  )}
                </Show>
                <Show when={orphanStepUps(slot).length || slot.connectable.length}>
                  <Show when={hasCard(slot)}>
                    <p class="vw-sublabel">{t("views.sources.addASource")}</p>
                  </Show>
                  <ul class="u-list vw-ledger vw-card" aria-label={t("views.sources.connectionsOf", { slot: slotLabel(slot.slot) })}>
                    <For each={orphanStepUps(slot)}>
                      {(s) => (
                        <li class="vw-lrow vw-crow">
                          <Ic i="i-plug" class="u-ic" />
                          <span class="vw-lt">
                            <span class="vw-ln">{s.label}</span>
                            <span class="vw-ls">{modeWord("read_only")}</span>
                          </span>
                          <Btn class="vw-sact" disabled={busy() !== null} onClick={() => stepUp(s)}>
                            {t("views.sources.allowWrites")}
                          </Btn>
                        </li>
                      )}
                    </For>
                    <For each={slot.connectable}>
                      {(c) => (
                        <li class="vw-lrow vw-crow">
                          <Ic i="i-plug" class="u-ic" />
                          <span class="vw-lt">
                            <span class="vw-ln">{c.label}</span>
                          </span>
                          <Btn class="vw-sact" disabled={busy() !== null} onClick={() => connect(c)}>
                            {t("views.sources.connect")}
                          </Btn>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
                <Show when={!slot.bound && !slot.choices.length && !slot.connectable.length && !orphanStepUps(slot).length}>
                  <ul class="u-list vw-ledger vw-card" aria-label={t("views.sources.of", { slot: slotLabel(slot.slot) })}>
                    <li class="vw-lrow vw-crow vw-none">{t("views.sources.noSourcesAvailable")}</li>
                  </ul>
                </Show>
              </section>
            )}
          </For>
        )}
      </Show>
    </Sheet>
  );
}
