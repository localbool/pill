// Where a run starts (spec 18 rev 6): one picker for every screen that sets it
// (Places' "Where new runs start", a project, a thread, and later the
// Assistant's "Where it runs"). Its choices are read from Places each time
// what they are made of changes (`places.targets`), grouped as the hub groups
// them: sandbox providers, Isolated VMs on machines, machines. Never a fixed list.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { allTargets } from "@pill/sync";
import type { PlaceTarget, PlaceTargets } from "@pill/sync";
import { useModel } from "../model";
import { Select } from "../Select";
import { unlistedTarget } from "../thread/execLocation";
import { failoverSaid, offeredChain } from "../thread/failover";
import { groupSaid, targetSaid } from "../thread/targetSaid";
import { reasonSaid } from "./targetReason";
import { displayedTargets } from "./placesWords";
import { NONE, localNodeOf, useTargets } from "./useTargets";
import { bracketed } from "../i18n/join";

export { useTargets } from "./useTargets";
export type { TargetScope } from "./useTargets";

/** The inherited choice's words: `Workspace default`, with where that is when there is one. */
export function inheritedLabel(targets: PlaceTargets | null, inherited: string | null | undefined, word: string): string {
  const at = inherited ? allTargets(targets ?? NONE).find((t) => t.target === inherited)?.label : "";
  return at ? bracketed(word, targetSaid(at)) : word;
}

/**
 * The picker. `none`: the choice that sets nothing (a thread inherits its project's, Places runs anywhere), left
 * out when there is none to offer. `targets`: an answer already read on the screen, shared rather than read twice.
 * A target that cannot take a run now is offered disabled, unless it is the one set: then why is said under it.
 * The order of providers it offers (`sandbox:auto`) is said short (`Home Sandbox (+3 failovers)`), the whole order the
 * select's tooltip while chosen; `short` leaves the word out (`Home Sandbox (+3)`). `noneTitle`: that tooltip for
 * `none`, when what it inherits is such an order.
 */
export function PlaceTargetPicker(props: {
  value: string | null;
  onChange: (target: string | null) => void;
  none?: string;
  noneTitle?: string;
  short?: boolean;
  label?: string;
  labelledby?: string;
  id?: string;
  project?: string | null;
  thread?: string | null;
  targets?: PlaceTargets | null;
  disabled?: boolean;
  class?: string;
}): JSX.Element {
  const own = props.targets === undefined ? useTargets(() => ({ project: props.project ?? null, thread: props.thread ?? null })) : null;
  const m = useModel();
  // An answer handed in is said as `useTargets` says its own (#36979), whoever read it: the same answer when it already is.
  const shown = displayedTargets();
  const targets = () => shown((props.targets !== undefined ? props.targets : own!()) ?? NONE, localNodeOf(m.workspace()));
  const chosen = (): PlaceTarget | undefined => (props.value ? allTargets(targets()).find((t) => t.target === props.value) : undefined);
  // A target set before and not offered: kept as the select's value, said by its kind for a pool ("Cloud sandbox") or
  // as no longer available (its node removed): `unlistedTarget`. A list of providers is such a pool: named here by its
  // kind alone, where the composer's chip names its first provider and counts the rest.
  const unlisted = () => unlistedTarget(targets(), props.value, m.workspace());
  const chainOf = (t: PlaceTarget | undefined) => (t ? offeredChain(allTargets(targets()), t.target) : null);
  const nameOf = (t: PlaceTarget) => {
    const chain = chainOf(t);
    return chain ? failoverSaid(chain, props.short) : targetSaid(t.label);
  };
  return (
    <span class={props.class ? `ptkw ${props.class}` : "ptkw"}>
      <Select
        class="ptk"
        id={props.id}
        aria-label={props.labelledby ? undefined : props.label}
        aria-labelledby={props.labelledby}
        aria-describedby={chosen() && !chosen()!.available && props.id ? `${props.id}-why` : undefined}
        title={props.value ? chainOf(chosen())?.full : props.noneTitle}
        disabled={props.disabled}
        value={props.value ?? ""}
        none={props.none}
        groups={targets().groups.map((g) => ({
          label: groupSaid(g.name),
          options: g.targets.map((t) => ({ value: t.target, name: nameOf(t), disabled: !t.available && t.target !== props.value })),
        }))}
        missing={unlisted() ? { value: props.value!, name: targetSaid(unlisted()!) } : undefined}
        onChange={(v) => props.onChange(v || null)}
      />
      <Show when={chosen() && !chosen()!.available && chosen()!.reason}>
        <span class="q ptkn" id={props.id ? `${props.id}-why` : undefined}>
          {reasonSaid(chosen()!.reason!)}
        </span>
      </Show>
    </span>
  );
}
