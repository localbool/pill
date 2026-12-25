// Where a run starts (spec 18 rev 6): one picker for every screen that sets it
// (Places' "Where new runs start", a project, a thread, and later the
// Assistant's "Where it runs"). Its choices are read from Places each time
// what they are made of changes (`places.targets`), grouped as the hub groups
// them: sandbox providers, Isolated VMs on machines, machines. Never a fixed list.

import { Show, createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { allTargets, targetsOf } from "@pill/sync";
import type { PlaceTarget, PlaceTargets, Row } from "@pill/sync";
import { lineDown, link, read, useHealth, useRows } from "../sync";
import { useModel } from "../model";
import { Select } from "../Select";
import { str } from "../ui";
import { unlistedTarget } from "../thread/execLocation";
import { failoverSaid, offeredChain } from "../thread/failover";
import { displayedTargets } from "./placesWords";

/**
 * `fresh`: a thread this page just started in `project`, on no machine yet. Until its own answer comes, what the
 * project's work was last told stands for it: a new top-level discussion reaches what its project's work reaches and
 * lives nowhere, so the hub's answer for it is the same (`hub/src/targets.rs` `read`).
 */
export type TargetScope = { project?: string | null; thread?: string | null; fresh?: boolean };

const NONE: PlaceTargets = { groups: [], default: null, safest: null };

// The last answer for each work, as the hub gave it (never a refusal's NONE): only a `fresh` thread's picker reads it,
// so a screen that changes from the new discussion to its thread never draws "Any place" while the answer comes.
const ANSWERS_MAX = 32;
const answers = new Map<string, PlaceTargets>();
function kept(scope: string, targets: PlaceTargets): void {
  answers.delete(scope);
  answers.set(scope, targets);
  while (answers.size > ANSWERS_MAX) answers.delete(answers.keys().next().value!);
}

/**
 * `places.targets` for some work (a project, a thread, or the workspace with neither), read again whenever what it
 * is drawn from changes: a node (its state, its VM, its name), the workspace (its providers and default), the
 * project, a node coming or going. `null` until the first answer (the line down is none); a hub that cannot answer
 * gives no targets.
 */
export function useTargets(scope?: () => TargetScope | null): Accessor<PlaceTargets | null> {
  const m = useModel();
  const health = useHealth();
  const nodes = useRows("node", () => ({ kind: "node" }));
  // What the hub's `reaching` is read from: each project's compartment and whether each compartment is sealed.
  const compartments = useRows("compartment", () => ({ kind: "compartment" }));
  // Each answer is kept with the work it was read for: another's (its targets, its `reaching`) is never shown while
  // this one's comes, not even within the flush that moves to it.
  const [got, setGot] = createSignal<{ scope: string; targets: PlaceTargets } | null>(null, { ownedWrite: true });
  const scopeKey = createMemo(() => {
    const s = scope ? scope() : {};
    return s === null ? null : scopeOf(s.project ?? null, s.thread ?? null);
  });
  const key = createMemo(() => {
    const s = scope ? scope() : {};
    if (s === null) return "";
    const project = s.project ? m.projects().find((p) => p.id === s.project) : undefined;
    const up = ((health()?.places as Row[] | undefined) ?? []).filter((x) => x.kind === "node").map((x) => `${str(x.id)}:${x.up ? 1 : 0}`);
    const w = m.workspace();
    // Only what a target is made of: a heartbeat that moves a row's rev and nothing else reads nothing.
    const ws = [w?.default_target ?? null, w?.hub_state ?? null, w?.local_node ?? null, ((w?.sandbox_providers as Row[] | undefined) ?? []).map((p) => [p?.id, p?.name, p?.state])];
    const ns = nodes().map((n) => {
      const r = (n.microvm ?? null) as Row | null;
      // An Agent-Managed server attached or detached reads the targets again (the hub never offers one).
      return [n.id, n.name, n.state ?? null, !!n.revoked, n.sandbox ?? null, !!n.agent_managed, n.vm ?? null, r ? [r.available, r.reason ?? null] : null];
    });
    const reach = m.places().map((p) => [p.id, p.node ?? null, p.reach ?? null]);
    const walls = [m.projects().map((p) => [p.id, p.compartment ?? null]), compartments().map((c) => [c.id, c.sealed === true])];
    return JSON.stringify([link(), s.project ?? null, s.thread ?? null, ws, ns, reach, project?.target ?? null, project?.compartment ?? null, up, walls]);
  });
  createEffect(key, (k) => {
    if (!k) return;
    const [, project, thread] = JSON.parse(k) as [number, string | null, string | null];
    const scope = scopeOf(project, thread);
    let live = true;
    // A burst of changes (a node's report and the default it moved) is read once.
    const t = setTimeout(() => {
      read<unknown>("places.targets", { ...(project ? { project } : {}), ...(thread ? { thread } : {}) })
        .then((a) => {
          const targets = targetsOf(a);
          kept(scope, targets);
          if (live) setGot({ scope, targets });
        })
        // The line down is no answer: still none, and the next line (`link` in the key) asks again.
        .catch((e) => live && !lineDown(e) && setGot((was) => (was && was.scope === scope ? was : { scope, targets: NONE })));
    }, 40);
    return () => {
      live = false;
      clearTimeout(t);
    };
  });
  const answer = (): PlaceTargets | null => {
    const g = got();
    const k = scopeKey();
    if (g && g.scope === k) return g.targets;
    // A thread just started here, its own answer still on its way: its last one, else its project's (`fresh`).
    const s = scope ? scope() : null;
    if (k === null || !s?.fresh) return null;
    return answers.get(k) ?? answers.get(scopeOf(s.project ?? null, null)) ?? null;
  };
  // As a screen says it (#36979): the hub's own machine named by its container reads "Pill hub", in every picker,
  // inherited choice and row read from here (Places, a project, a role, a thread's picker). Read in the same flush as
  // the answer (never a memo a flush behind it); the same answer gives back the same object.
  const shown = displayedTargets();
  return () => {
    const a = answer();
    return a && shown(a, localNodeOf(m.workspace()));
  };
}

/** The hub's own machine, as the workspace names it; null with none. */
const localNodeOf = (w: Row | null | undefined): string | null => str(w?.local_node) || null;

/** The work an answer of `places.targets` is for, as one string. */
const scopeOf = (project: string | null, thread: string | null) => `${project ?? ""}\u0000${thread ?? ""}`;

/** The inherited choice's words: `Workspace default`, with where that is when there is one. */
export function inheritedLabel(targets: PlaceTargets | null, inherited: string | null | undefined, word: string): string {
  const at = inherited ? allTargets(targets ?? NONE).find((t) => t.target === inherited)?.label : "";
  return at ? `${word} (${at})` : word;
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
    return chain ? failoverSaid(chain, props.short) : t.label;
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
          label: g.name,
          options: g.targets.map((t) => ({ value: t.target, name: nameOf(t), disabled: !t.available && t.target !== props.value })),
        }))}
        missing={unlisted() ? { value: props.value!, name: unlisted()! } : undefined}
        onChange={(v) => props.onChange(v || null)}
      />
      <Show when={chosen() && !chosen()!.available && chosen()!.reason}>
        <span class="q ptkn" id={props.id ? `${props.id}-why` : undefined}>
          {chosen()!.reason}
        </span>
      </Show>
    </span>
  );
}
