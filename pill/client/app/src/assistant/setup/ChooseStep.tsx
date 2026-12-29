// Step 1, "Choose a channel" (7.7): the catalog's services, in the hub's order, as rows. A service several providers
// offer (iMessage: Linq, Photon, Sendblue) opens "Choose how {service} connects": on the desktop one panel of equal
// columns (three; four providers two by two; more in rows of three) whose parts line up (name, summary, "What you
// need", "Plans and limits", the button; a part with nothing to say has no heading); on the phone rows of the same
// make, the provider's name over what sets it apart, "Current" before the chevron on the one in use. Everything shown
// comes from the catalog; nothing is sorted here. Under the services, "Custom plugins": "Attach a plugin" and "Create a
// plugin with an agent", under a heading one level below the page's (an h2 on the phone, whose bar holds the h1; an h3
// under the desktop's step heading). A plugin attached by hand is a service above, unless it is not offered: the hub
// folded it into another entry, or `offered` (setupWords.ts) dropped it as a bare fallback beside named providers. Then,
// while no channel runs on it, it is a row under "Custom plugins" with its Remove (`removableFolded`). This step has
// no foot.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn } from "../../kit/Button";
import { List, Row } from "../../kit/Row";
import { Confirm } from "../../kit/Sheet";
import { Note } from "../../kit/States";
import { phone } from "../../kit/frame";
import { Ic } from "../../ui";
import { lineIcon } from "../logic";
import { iconMask, offeredServices, removableFolded, safeIcon } from "./setupModel";
import type { SetupEvent, SetupState } from "./setupModel";
import { WORDS, cantRemove, foldedName, foldedNote, providerButton, providerHeading, serviceLine, who } from "./setupWords";
import type { Entry, FoldedPlugin } from "./setupWords";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";
import { joinList, noteAfter } from "../../i18n/join";

/**
 * An entry's mark: its package's own icon once made safe (plain shapes, a mask over the theme's ink, so it reads in
 * Dark and Light like the app's own icons), else the app's own for the service. A service several providers offer is
 * the app's bubble (8.2).
 */
export function Pic(props: { entry?: Entry; many?: boolean }): JSX.Element {
  const safe = () => (props.many || !props.entry ? null : safeIcon(props.entry.icon_svg));
  return (
    <Show when={safe()} fallback={<Ic i={props.many || !props.entry ? "i-bubble" : lineIcon(props.entry.id, props.entry.name)} class="u-ic uw-pic" />}>
      {(svg) => <span class="u-ic uw-pic uw-pic-mask" style={{ "--uw-pic": iconMask(svg()) }} aria-hidden="true" />}
    </Show>
  );
}

/** A row's second line reads as a label: no full stop at its end. */
const label = (s: string | null | undefined) => String(s ?? "").replace(/[.!?]+\s*$/, "");
/** On the phone a row keeps the summary's first clause, so nothing is cut short; the summary in full leads step 2. */
const clause = (s: string | null | undefined) => label(String(s ?? "").split(/[,:]\s/)[0]);

/** What sets a provider apart: its summary less the lead-in that names the service and the provider again. */
export function apart(e: Pick<Entry, "name" | "via" | "summary">): string {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc(e.name)} through ${esc(who(e))}[^,:]*[,:]\\s+(.+)$`).exec(e.summary ?? "");
  return m ? m[1]![0]!.toUpperCase() + m[1]!.slice(1) : (e.summary ?? "");
}

/** What a provider asks for before it can connect: its keys and the settings it cannot do without. */
export const needs = (e: Entry) => [...e.auth.filter((f) => (f.kind === "secret" || f.kind === "oauth") && f.required !== false).map((f) => f.label), ...e.settings.filter((f) => f.required).map((f) => f.label)];

/** The plans a provider names in its `plan` setting's options, past "Detect automatically". */
const plansOf = (e: Entry) => {
  const plan = e.settings.find((f) => f.name === "plan" && f.options);
  return (plan?.options ?? []).filter((o) => o.value !== plan?.default).map((o) => o.label);
};

export function ChooseStep(props: {
  state: SetupState;
  entries: readonly Entry[];
  dispatch: (ev: SetupEvent) => void;
  onAttach: () => void;
  onCreate: () => void;
  /**
   * Removes a folded plugin attached by hand, `name` as its question named it (a same-name copy with its version): null
   * once removed, else the hub's refusal in its own words.
   */
  onRemoveFolded: (plugin: FoldedPlugin, name: string) => Promise<string | null>;
}): JSX.Element {
  const services = () => offeredServices(props.entries, props.state);
  const saved = () => props.entries.find((e) => e.id === props.state.saved);
  const open = () => services().find((s) => s.name === props.state.service && s.entries.length > 1);
  // Only while adding: a channel that exists (or moves provider) keeps step 1 to its services.
  const folded = () => (props.state.channel || props.state.changing ? [] : removableFolded(props.entries, props.state));
  /** The folded plugins listed, which a same-name copy is told apart from (by its version). */
  const shownFolded = () => folded().map((f) => f.plugin);
  /** The folded plugin asked about, named as its Remove named it when pressed (a list read again keeps the question's words). */
  const [target, setTarget] = createSignal<{ plugin: FoldedPlugin; name: string } | null>(null);
  const [removeBusy, setRemoveBusy] = createSignal(false);
  const [removeWhy, setRemoveWhy] = createSignal("");
  let root: HTMLDivElement | undefined;
  /** The folded plugin whose Remove asked the question last: still listed or not, as the question closes. */
  let asked: string | null = null;
  // Refused for good: the list read again behind the refusal no longer lists it (a channel runs on it now). The
  // question says why, alone, and only closes; still listed (the hub out a moment), it asks again as it was.
  const blockedFolded = () => !!removeWhy() && !!target() && !folded().some((f) => f.plugin.id === target()!.plugin.id);
  /**
   * Where the question gives the focus back: "Attach a plugin", in the same section, once the Remove pressed is no
   * longer listed (removed, or gone behind a refusal), as the form's Back and Cancel leave it; else nothing, its Remove.
   * The question's own return, so nothing else moves the focus as it closes. Not once the wizard is gone (closed while
   * `plugin.remove` was out): no focus is chased in a step no longer drawn.
   */
  const returnTo = (): HTMLElement | null => {
    if (!root?.isConnected || !asked) return null;
    if (root.querySelector(`[data-uw-focus="folded-${CSS.escape(asked)}"]`)) return null;
    return root.querySelector<HTMLElement>('[data-uw-focus="attach-row"]');
  };
  const removeNow = async () => {
    const t = target();
    if (!t || removeBusy()) return;
    setRemoveBusy(true);
    setRemoveWhy("");
    const why = await props.onRemoveFolded(t.plugin, t.name);
    setRemoveBusy(false);
    if (why) return void setRemoveWhy(why);
    // The Remove pressed went with its row (the list read again before the question closed): `returnTo` says where.
    setTarget(null);
  };
  const cancelRemove = () => {
    const t = target();
    if (!t || removeBusy()) return;
    // Its row gone meanwhile (the list read again behind a refusal): `returnTo` sends the focus where a removal does.
    setTarget(null);
  };
  return (
    <div class="uw-choose" ref={(el) => (root = el)}>
      <Show
        when={open()}
        fallback={
          <>
            <p class="u-sr" tabindex={-1} data-uw-focus="services">
              {WORDS.channelsList}
            </p>
            <List card label={WORDS.channelsList} class="uw-rows">
              {/* Keyed by name, each provider by id: a list read again (a late attach) keeps the rows, and a focus on one. */}
              <For each={services()} keyed={(s) => s.name}>
                {(svc) => (
                  <li>
                    <Row
                      icon={<Pic entry={svc().entries[0]} many={svc().entries.length > 1} />}
                      name={svc().name}
                      second={svc().entries.length > 1 ? serviceLine(svc().entries) : phone() ? clause(svc().entries[0]?.summary) : label(svc().entries[0]?.summary)}
                      trail={saved()?.name === svc().name ? <span class="uw-cur">{WORDS.current}</span> : undefined}
                      chevron
                      onClick={() => props.dispatch({ t: "open_service", name: svc().name })}
                    />
                  </li>
                )}
              </For>
            </List>
            <div class="uw-more-plugins" data-uw-part="custom-plugins">
              <Show when={phone()} fallback={<h3 class="uw-h3">{WORDS.customPlugins}</h3>}>
                <h2 class="uw-h3">{WORDS.customPlugins}</h2>
              </Show>
              <List card label={WORDS.customPlugins} class="uw-rows">
                <li>
                  {/* The row the form's Back and Cancel return the focus to. */}
                  <Row
                    icon={<Ic i="i-plug" class="u-ic uw-pic" />}
                    name={WORDS.attachPlugin}
                    second={WORDS.attachPluginSub}
                    chevron
                    ref={(el) => el.setAttribute("data-uw-focus", "attach-row")}
                    onClick={() => props.onAttach()}
                  />
                </li>
                <li>
                  <Row icon={<Ic i="i-compose" class="u-ic uw-pic" />} name={WORDS.createPlugin} second={WORDS.createPluginSub} chevron onClick={() => props.onCreate()} />
                </li>
              </List>
              {/* Attached by hand, replaced by a built-in or newer one, run by no channel: each plain, its Remove apart. */}
              <Show when={folded().length}>
                <List card label={WORDS.foldedList} class="uw-rows uw-folded">
                  <For each={folded()} keyed={(f) => f.plugin.id}>
                    {(f) => (
                      <li class="uw-folded-row">
                        <Row
                          icon={<Ic i="i-plug" class="u-ic uw-pic" />}
                          name={
                            <>
                              <span class="uw-folded-n">{f().plugin.name}</span>
                              <Show when={f().plugin.version}>
                                <span class="uw-folded-v">v{f().plugin.version.replace(/^v/i, "")}</span>
                              </Show>
                            </>
                          }
                          second={foldedNote(f().host, f().beside)}
                          trail={
                            <Btn
                              kind="danger"
                              aria-label={t("assistant.approved.removeWho", { name: foldedName(f().plugin, shownFolded()) })}
                              ref={(el) => el.setAttribute("data-uw-focus", `folded-${f().plugin.id}`)}
                              onClick={() => {
                                setRemoveWhy("");
                                asked = f().plugin.id;
                                setTarget({ plugin: f().plugin, name: foldedName(f().plugin, shownFolded()) });
                              }}
                            >
                              {WORDS.remove}
                            </Btn>
                          }
                        />
                      </li>
                    )}
                  </For>
                </List>
              </Show>
            </div>
            <Confirm
              open={!!target()}
              title={blockedFolded() ? cantRemove(target()?.name ?? "") : t("assistant.approved.removeAsk", { name: target()?.name ?? "" })}
              lead={blockedFolded() ? "" : WORDS.removePluginLead}
              ok={blockedFolded() ? "" : WORDS.removePlugin}
              safe={blockedFolded() ? WORDS.close : undefined}
              danger
              busy={removeBusy()}
              why={removeWhy()}
              onOk={() => void removeNow()}
              onCancel={cancelRemove}
              returnTo={returnTo}
            />
          </>
        }
      >
        {(svc) => (
          <Show
            when={phone()}
            fallback={
              <>
                <div class="uw-prov-top">
                  <h3 class="uw-h3" tabindex={-1} data-uw-focus="providers">
                    {providerHeading(svc().name)}
                  </h3>
                  <Btn onClick={() => props.dispatch({ t: "other_channels" })}>{WORDS.otherChannels}</Btn>
                </div>
                <Show when={props.state.channel}>
                  <Note icon="i-swap">{WORDS.switchNote}</Note>
                </Show>
                <div class="uw-provs u-panel u-on-panel" data-n={svc().entries.length}>
                  <For each={svc().entries} keyed={(e) => e.id}>
                    {(e) => (
                      <section class="uw-prov" aria-label={who(e())} data-current={e().id === props.state.saved ? "" : undefined}>
                        <div class="uw-prov-n">
                          <Pic entry={e()} />
                          <h4>{who(e())}</h4>
                          <Show when={e().id === props.state.saved}>
                            <span class="uw-cur">
                              <Ic i="i-check" class="u-ic" />
                              {WORDS.current}
                            </span>
                          </Show>
                        </div>
                        <p class="uw-prov-s">{e().summary}</p>
                        {/* A part with nothing in it keeps its place in the grid, empty: no heading over nothing. */}
                        <div class="uw-prov-k">
                          <Show when={needs(e()).length}>
                            <h5>{WORDS.whatYouNeed}</h5>
                            <ul>
                              <For each={needs(e())}>{(n) => <li>{n}</li>}</For>
                            </ul>
                          </Show>
                        </div>
                        <div class="uw-prov-k">
                          <Show when={plansOf(e()).length || e().tips.length}>
                            <h5>{WORDS.plansAndLimits}</h5>
                            <Show when={plansOf(e()).length}>
                              <p>{joinList(plansOf(e()))}</p>
                            </Show>
                            <Show when={e().tips.length}>
                              <dl class="uw-stack">
                                <For each={e().tips}>
                                  {(t) => (
                                    <div>
                                      <dt>{t.title}</dt>
                                      <dd>{t.text}</dd>
                                    </div>
                                  )}
                                </For>
                              </dl>
                            </Show>
                          </Show>
                        </div>
                        <div class="uw-prov-go">
                          <Btn onClick={() => props.dispatch({ t: "pick", entry: e().id })}>
                            {providerButton(e(), props.state.channel ? { current: e().id === props.state.saved } : null)}
                          </Btn>
                        </div>
                      </section>
                    )}
                  </For>
                </div>
              </>
            }
          >
            <p class="uw-lead" tabindex={-1} data-uw-focus="providers">
              {noteAfter(providerHeading(svc().name), "").trimEnd()}
            </p>
            <Show when={props.state.channel}>
              <Note icon="i-swap">{WORDS.switchNote}</Note>
            </Show>
            <List label={providerHeading(svc().name)} class="uw-rows">
              <For each={svc().entries} keyed={(e) => e.id}>
                {(e) => (
                  <li>
                    <Row
                      icon={<Pic entry={e()} />}
                      name={who(e())}
                      second={e().id === props.state.saved ? clause(apart(e())) : label(apart(e()))}
                      trail={e().id === props.state.saved ? <span class="uw-cur">{WORDS.current}</span> : undefined}
                      chevron
                      onClick={() => props.dispatch({ t: "pick", entry: e().id })}
                    />
                  </li>
                )}
              </For>
            </List>
          </Show>
        )}
      </Show>
    </div>
  );
}
