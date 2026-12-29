// Banked resets of a harness's one sign-in, on its page in Settings,
// Harnesses: each reset, what the hub's planner advises on it, and what may
// be done with it now. Every action is a record command
// (`account.spend_reset`, `account.spend_when_best`), so an agent does the
// same with its tools. The plan itself is the hub's (`advice` on each reset,
// `hub.reset_plan` whole); nothing here guesses at one.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { resetsOf, scopeWords, stateOf } from "@pill/sync";
import type { Row, SavedReset } from "@pill/sync";
import { now, str } from "../ui";
import { SwitchIn, Why, useAct } from "./Form";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

const H = 3_600_000;
/** Under this long to lapse, its countdown stands out. */
const HOT_MS = 48 * H;

/** A scope kept to one name (`scopeWords`): `Opus only`. */
const ONLY = /^(.+) only$/s;
/** A reset's scope as it is drawn: `scopeWords` says it in English, a model's own name as it is. */
function scopeSaid(scope: string): string {
  const words = scopeWords(scope);
  const one = ONLY.exec(words)?.[1];
  return one ? t("settings.resets.only", { name: one }) : words === "All models" ? t("settings.resets.allModels") : words === "Some models" ? t("settings.resets.someModels") : words;
}

const pct = (share: number) => Math.round(Math.min(1, Math.max(0, share)) * 100);

/** A span of time as the rest of Settings says it: 45 min, 18 h, 3 d. */
export function span(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return t("settings.auth.min", { m: Math.max(1, m) });
  if (m < 48 * 60) return t("settings.auth.h", { m: Math.round(m / 60) });
  return t("settings.auth.d", { m: Math.round(m / (24 * 60)) });
}

/** A planned moment: its weekday and time, in the member's own zone. */
export function when(at: number, from: number): string {
  if (at <= from + H) return t("settings.resets.now");
  return new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));
}

/** The arguments that name a reset: its id, or for an old row the window it clears. */
const named = (account: string, r: SavedReset) => (r.id ? { account, reset_id: r.id } : { account, clears: r.clears });

/** What may be done with one reset, as it stands. */
function Actions(props: { account: string; reset: SavedReset }): JSX.Element {
  const { why, busy, act } = useAct(() => t("settingsInline.form.notChanged"));
  const r = () => props.reset;
  const state = () => stateOf(r(), now());
  const scope = () => scopeSaid(r().scope);
  const useNow = (can: boolean) => (
    <button type="button" class="btn" disabled={!can || busy()} aria-label={t("settings.resets.useResetNow", { scope: scope() })} onClick={() => void act("account.spend_reset", named(props.account, r()))}>
      {t("settings.deviceConnections.useNow")}
    </button>
  );
  const whenBest = () => (
    <label class="tgl">
      <SwitchIn checked={r().when_best} busy={busy()} label={t("settings.resets.spendResetWhenBest", { scope: scope() })} onChange={(on) => void act("account.spend_when_best", { ...named(props.account, r()), on })} />
      <span class="q">{t("settings.resets.spendWhenBest")}</span>
    </label>
  );
  return (
    <div class="bnk-a">
      <Show when={state().kind === "ready"}>
        {useNow(true)}
        {whenBest()}
      </Show>
      <Show when={state().kind === "below_threshold"}>
        {useNow(false)}
        <span class="rsb">{t("settings.resets.belowClaimThreshold")}</span>
        {whenBest()}
      </Show>
      <Show when={state().kind === "cooldown"}>
        {(() => {
          const s = state();
          const until = s.kind === "cooldown" ? s.until : null;
          return <span class="rsb">{until ? t("settings.resets.cooldown", { span: span(until - now()) }) : t("settings.resets.cooldown2")}</span>;
        })()}
      </Show>
      <Show when={state().kind === "not_started"}>
        {(() => {
          const s = state();
          const at = s.kind === "not_started" ? s.at : null;
          return <span class="rsb">{at ? t("settings.resets.starts", { span: span(at - now()) }) : t("settings.updates.notStarted")}</span>;
        })()}
      </Show>
      <Show when={state().kind === "paused"}>
        <span class="rsb">{t("settingsInline.projectPage.paused")}</span>
      </Show>
      <Show when={state().kind === "unavailable"}>
        <span class="rsb">{t("settings.places.unavailable")}</span>
      </Show>
      <Why why={why()} />
    </div>
  );
}

/** Its expiry, standing out once it is close. */
function Expires(props: { at: number | null }): JSX.Element {
  return (
    <Show when={props.at}>
      {(at) => <span class={at() - now() < HOT_MS ? "rsb hot" : "q"}>{t("settings.resets.expires", { span: span(at() - now()) })}</span>}
    </Show>
  );
}

/** Why now, or when: what it gives back, and what happens to the week. */
export function reasons(reset: SavedReset, all: SavedReset[], at: number): string[] {
  const a = reset.advice;
  if (!a) return [];
  if (a.kind === "spend") {
    const out = [when(a.at, at), t("settings.resets.aboutH", { pct: pct(a.restores), hours: Math.round(a.hours) })];
    if (a.restarts_week) out.push(t("settings.resets.restarts7DayCycle"));
    else if (a.natural_reset_at && a.natural_reset_at > a.at) out.push(t("settings.resets.naturalResetLater", { span: span(a.natural_reset_at - a.at) }));
    if (typeof a.narrower === "number") {
      const narrow = all.find((r) => r.scope !== "all" && r.scope !== reset.scope);
      const name = narrow ? (ONLY.exec(scopeWords(narrow.scope))?.[1] ?? scopeSaid(narrow.scope)) : t("settings.resets.narrower");
      out.push(t("settings.resets.resetGivesVsAllModel", { name, pct: pct(a.narrower), pct2: pct(a.restores) }));
    }
    return out;
  }
  if (a.kind === "expiring") return [t("settings.resets.best", { when: when(a.at, at) }), `+${pct(a.restores)}%`];
  return [];
}

/** The order a sign-in's resets are listed in: the one to spend now first, then the first to lapse. */
function ordered(list: SavedReset[], at: number): SavedReset[] {
  const rank = (r: SavedReset) => (r.advice?.kind === "spend" && r.advice.at <= at + H ? 0 : 1);
  return [...list].sort((x, y) => rank(x) - rank(y) || (x.expires_at ?? Infinity) - (y.expires_at ?? Infinity));
}

/** A sign-in's banked resets, each a row under its windows. Nothing while none is banked. */
export function BankedRows(props: { account: Row }): JSX.Element {
  const name = () => str(props.account.name);
  const resets = () => ordered(resetsOf(props.account, now()), now());
  return (
    <For each={resets()} keyed={(r) => r.id || r.clears}>
      {(r) => {
        const lines = () => reasons(r(), resets(), now());
        return (
          <div class="kv bnk-r">
            <span class="kl">{t("settings.resets.banked")}</span>
            <div class="vt bnk-d">
              <div class="bnk-h">
                <span class="rsb">{scopeSaid(r().scope)}</span>
                <Show when={r().left > 1}>
                  <span class="q">{t("settings.resets.left", { left: r().left })}</span>
                </Show>
                <Expires at={r().expires_at} />
              </div>
              <Show when={lines().length}>
                <p class="bnk-w">
                  <For each={lines()}>{(l) => <span>{l}</span>}</For>
                </p>
              </Show>
              <Actions account={name()} reset={r()} />
            </div>
          </div>
        );
      }}
    </For>
  );
}
