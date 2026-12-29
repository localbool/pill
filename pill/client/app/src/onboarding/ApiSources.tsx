// A harness's API providers in the setup guide: the one it runs on, with the models it has on there, or on several
// sources a row and a switch each. Their models are picked in the guide's one sheet (`s.api.pick`).

import { For, Show, createEffect, createMemo, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Select } from "../Select";
import { Btn } from "../kit/Button";
import { Row as LRow } from "../kit/Row";
import { focusAdrift } from "../shell/focusBack";
import { plainWords } from "../shell/refusals";
import { now, str } from "../ui";
import { Fact, RowSwitch, readAccounts, whereSays } from "../settings/Auth";
import { Why, useAct } from "../settings/Form";
import { testedWords } from "../settings/authModel";
import { apiProvidersFor, providerNameFor, providerNames, setSourcesArgs, sourcesCount, withSource } from "../settings/harnessAuth";
import type { Auth } from "../settings/harnessAuth";
import { picksModels } from "../settings/picksModels";
import { PickModels } from "../settings/PickModels";
import type { Row } from "@pill/sync";
import type { Setup } from "./live";
import { modelsSay } from "./providers";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";
import "../design/add-models.css";

export function ApiSources(props: { harness: string; label: string; s: Setup; onPick: (provider: string) => Promise<boolean>; onAdd: () => void }): JSX.Element {
  const s = props.s;
  const providers = createMemo(() => apiProvidersFor(props.harness, s.accounts()));
  const several = () => s.sourcesOf(props.harness);
  const auth = () => s.authOf(props.harness);
  const current = (): Row | null => {
    const a = auth();
    return !several() && a.mode === "api" ? a.provider : null;
  };
  const { why, busy, act } = useAct(untrack(() => t("onboarding.notChanged")), (r) => plainWords(r, ""));
  const labels = createMemo(() => providerNames(providers()));
  const as = (p: Row): Auth => ({ mode: "api", provider: p, name: str(p.name), explicit: true });
  const count = () => (several() ? providers().filter((p) => several()!.providers.includes(str(p.name))) : current() ? [current()!] : []).reduce((n, p) => n + s.api.on(props.harness, as(p)), 0);
  const joined = () => (several() ? several()!.providers.length > 0 : !!current());
  const flip = (p: Row, on: boolean) => {
    const args = setSourcesArgs(props.harness, withSource(several()!, { provider: str(p.name) }, on));
    if (args) void act("harness.set_sources", args).then((ok) => ok && void readAccounts());
  };
  const words = (p: Row) => (p.state === "off" ? t("onboarding.api.off") : modelsSay(s.api.on(props.harness, as(p))));
  const failed = () => {
    const said = current()?.state !== "off" && testedWords((current()?.api as Row | undefined)?.tested as Parameters<typeof testedWords>[0], now());
    return said && said.bad ? said.words : "";
  };
  return (
    <div class="acx-panel hx-api" role="group" aria-label={t("onboarding.api.group", { name: props.label })}>
      <Show when={providers().length} fallback={<p class="u-set-none">{t("onboarding.api.none")}</p>}>
        <ul class="u-list acx-rows">
          <Show
            when={several()}
            fallback={
              <>
                <Show
                  when={current() && providers().length < 2 && current()}
                  fallback={
                    <>
                      <Fact
                        class="u-set-choice"
                        name={t("onboarding.api.provider")}
                        second={current() ? whereSays(current()!) : undefined}
                        trail={
                          <Select
                            class="hx-sel"
                            aria-label={t("onboarding.api.providerFor", { name: props.label })}
                            value={str(current()?.name)}
                            placeholder={current() ? undefined : t("onboarding.api.choose")}
                            disabled={busy()}
                            options={providers().map((o) => ({ value: str(o.name), name: labels().get(str(o.name)) ?? str(o.name) }))}
                            onChange={(v) => v && v !== str(current()?.name) && void props.onPick(v)}
                          />
                        }
                      />
                      <Show when={current() && picksModels()}>
                        <Fact name={t("common.models")} value={t("onboarding.api.countOn", { n: count() })} />
                      </Show>
                    </>
                  }
                >
                  {/* The one there is, and it runs on it: nothing to choose, so its own name leads. */}
                  {(p) => (
                    <li data-source={`api:${str(p().name)}`}>
                      <LRow name={providerNameFor(p(), { harness: props.harness, accounts: s.accounts() })} second={whereSays(p())} trail={picksModels() ? <span class="u-set-v num">{words(p())}</span> : undefined} />
                    </li>
                  )}
                </Show>
                <Show when={failed()}>{(w) => <Fact name={t("onboarding.api.connection")} value={w()} fault />}</Show>
              </>
            }
          >
            {(now) => (
              <For each={providers()} keyed={(p) => str(p.name)}>
                {(p) => {
                  const on = () => now().providers.includes(str(p().name));
                  // The hub takes no harness off its last source.
                  const last = () => on() && sourcesCount(now()) === 1;
                  return (
                    <li data-source={`api:${str(p().name)}`}>
                      <LRow
                        name={labels().get(str(p().name)) ?? str(p().name)}
                        second={
                          <span class="ms-says">
                            <span class="u-chip">API</span>
                            <span class={p().state === "off" && on() ? "ms-tok fault" : "ms-tok"}>{words(p())}</span>
                          </span>
                        }
                        trail={<RowSwitch checked={on()} label={t("onboarding.api.useFor", { provider: labels().get(str(p().name)) ?? str(p().name), name: props.label })} disabled={busy() || last()} onCheckedChange={(v) => flip(p(), v)} />}
                      />
                    </li>
                  );
                }}
              </For>
            )}
          </Show>
        </ul>
      </Show>
      <Why why={why()} />
      <div class="u-set-foot">
        <Show when={joined() && picksModels()}>
          <Btn kind={count() ? "" : "pri"} class="onb-pick" aria-haspopup="dialog" onClick={() => s.api.pick({ harness: props.harness, label: props.label, setup: true })}>
            {t("common.kit.pick.add")}
          </Btn>
        </Show>
        <Btn kind={providers().length ? "" : "pri"} onClick={props.onAdd}>
          {t("onboarding.api.add")}
        </Btn>
      </div>
    </div>
  );
}

/** The guide's one Add models sheet. Closed, the focus goes on: to Continue once the harness can run, else back to its row's Add models. */
export function GuidePick(props: { s: Setup }): JSX.Element {
  const s = props.s;
  let last = "";
  const on = () => {
    const p = s.api.picking();
    if (p) last = p.row;
    return p;
  };
  // Closed before the hub's rows say it runs: the focus waits on its row's button.
  let waits = false;
  const next = (): HTMLElement | null => {
    const row = last && document.querySelector(`.onb [data-harness="${CSS.escape(last)}"]`);
    waits = !!last && !s.api.runs(last);
    if (!waits) return document.querySelector<HTMLElement>(".onb :is(.ofl-acts, .onb-acts) .onb-btn.pri");
    return row ? (row.querySelector<HTMLElement>(".onb-pick") ?? row.querySelector<HTMLElement>(".onb-hb")) : document.querySelector<HTMLElement>(".onb .onb-pick");
  };
  // They say so a moment later: it goes on from there, or from nowhere where that button went as the row came to be Ready.
  const runs = createMemo(() => !s.api.picking() && !!last && s.api.runs(last));
  createEffect(runs, (ok) => {
    if (!ok || !waits) return;
    waits = false;
    const to = next();
    if (focusAdrift(to) || document.activeElement?.matches(`.onb [data-harness="${CSS.escape(last)}"] .onb-pick`)) to?.focus({ preventScroll: true });
  });
  return <PickModels picking={on()} onClose={() => s.api.pick(null)} accounts={s.accounts()} authOf={s.authOf} routing={s.api.routing()} pillRouter={s.pillRouter()} models={s.api.models()} returnTo={next} />;
}
