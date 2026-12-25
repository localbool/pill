// A machine's disk on its page (Settings, Places): what its Pill folder holds, as it last said, with a fresh look and a
// cleanup now ("Storage"); and how its cleanup is set ("Disk cleanup"), which the hub keeps and sends the machine as it
// connects, so it is set while the machine is away too. Mounted by Places only where the hub offers it (the
// `disk_retention_ui` feature): nothing here is drawn, and none of its commands sent, elsewhere.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { status } from "../sync";
import { iso, str } from "../ui";
import { plainWords } from "../shell/refusals";
import { LActs, LRow, LRows, LSection } from "./DetailParts";
import { LChoice, LSwitch, PressPill, Why, useAct } from "./Form";
import type { Wrote } from "./Form";
import { since, useSecond } from "./Overlay";
import { NO_LINE, lineUp } from "./vaultParts";
import { ASKS, LIMITS, answered, automaticOn, counted, effectiveHarnesses, isSet, limitArgs, limitOptions, limitValue, machineWords, markOf, partsOf, reportOf, retentionOf, sharedCap, sizeSaid, sweepSaid } from "./nodeStorageModel";
import type { Asked, HarnessUse, LimitGroup, Mark, Part, Retention, StorageReport } from "./nodeStorageModel";
import "./node-storage.css";

/** How long a cleanup's result is news: said to a screen reader, and "Last cleanup" marked as just in. */
const RESULT_MS = 10_000;

/** Short facts side by side, apart by room alone; each, as every figure here, in its own order right to left too (`iso`). */
function Facts(props: { of: string[] }): JSX.Element {
  return (
    <span class="nsto-facts">
      <For each={props.of}>{(fact) => <span class="num">{iso(fact)}</span>}</For>
    </span>
  );
}

/** A figure under its name; `fresh`, just in: it ticks once, as Usage's figure does. */
function Stat(props: { name: string; value: string; more?: string; fresh?: boolean }): JSX.Element {
  return (
    <div data-fresh={props.fresh ? "" : undefined}>
      <dt>{props.name}</dt>
      <dd class="num">
        <span>{iso(props.value)}</span>
        <Show when={props.more}>
          <span class="nsto-more">{iso(props.more!)}</span>
        </Show>
      </dd>
    </div>
  );
}

/** What it holds, at a glance: the bar, the figures under it, and what the last cleanup could not do. */
function Glance(props: { report: StorageReport; now: number; fresh: boolean }): JSX.Element {
  const r = () => props.report;
  return (
    <>
      {/* The rows say all of it in words. */}
      <div class="nsto-bar" aria-hidden="true">
        <For each={partsOf(r()).filter((p) => p.bytes > 0)} keyed={(p) => p.id}>
          {(p) => <span data-part={p().id} style={{ "flex-grow": String(p().percent) }} />}
        </For>
      </div>
      <dl class="nsto-stats">
        <Stat name="Used" value={sizeSaid(r().total)} />
        <Stat name="Reclaimable" value={sizeSaid(r().reclaimable)} />
        <Show when={r().diskTotal > 0}>
          <Stat name="Disk free" value={sizeSaid(r().diskFree)} more={`of ${sizeSaid(r().diskTotal)}`} />
        </Show>
        <Show when={r().sweep}>{(s) => <Stat name="Last cleanup" value={sweepSaid(s())} more={since(s().at, props.now)} fresh={props.fresh} />}</Show>
      </dl>
      <Show when={r().error}>
        <p class="us-none fault" role="alert">
          {iso(machineWords(plainWords(r().error, "The last cleanup or check didn't finish")))}
        </p>
      </Show>
    </>
  );
}

/** What it is made of: a row a part, its mark its lane's tone in the bar, and under Harness sessions a line a harness, held to the cap `set` here. */
function Parts(props: { report: StorageReport; set: Retention }): JSX.Element {
  const r = () => props.report;
  const harnesses = createMemo(() => effectiveHarnesses(r().harnesses, props.set));
  const cap = createMemo(() => sharedCap(harnesses()));
  /** A part that holds nothing says so by its size alone. */
  const facts = (p: Part): string[] =>
    !p.bytes
      ? []
      : p.id === "threads"
        ? [counted(r().folders, "folder"), counted(r().worktrees, "worktree")]
        : p.id === "harnesses"
          ? [counted(harnesses().reduce((a, h) => a + h.sessions, 0), "session"), ...(cap() ? [`Cap ${sizeSaid(cap()!)} each`] : [])]
          : p.id === "engine"
            ? [`Engine ${sizeSaid(r().engine)}`, `Database ${sizeSaid(r().database)}`]
            : [];
  /** Its own cap only where they differ, and only while it is within it: past it, the badge says by how much. */
  const harnessFacts = (h: HarnessUse) => [counted(h.sessions, "session"), ...(cap() === null && h.cap && !h.over ? [`Cap ${sizeSaid(h.cap)}`] : [])];
  return (
    <LRows label="Storage by kind">
      <For each={partsOf(r())} keyed={(p) => p.id}>
        {(p) => (
          <>
            <LRow
              class="nsto-part"
              lead={<span class="nsto-key" data-part={p().id} />}
              name={p().name}
              line={facts(p()).length ? <Facts of={facts(p())} /> : undefined}
              value={sizeSaid(p().bytes)}
              data={{ "data-part-row": p().id }}
            />
            <Show when={p().id === "harnesses"}>
              <For each={harnesses()} keyed={(h) => h.id}>
                {(h) => (
                  <LRow
                    class="nsto-sub"
                    name={h().name}
                    line={<Facts of={harnessFacts(h())} />}
                    end={
                      <>
                        <Show when={h().over > 0}>
                          <span class="u-chip num nsto-over">{iso(`Over cap +${sizeSaid(h().over)}`)}</span>
                        </Show>
                        <span class="us-row-v">{iso(sizeSaid(h().bytes))}</span>
                      </>
                    }
                    data={{ "data-harness": h().id }}
                  />
                )}
              </For>
            </Show>
          </>
        )}
      </For>
    </LRows>
  );
}

export function NodeStorage(props: { node: Row; online: boolean; hubUp: boolean }): JSX.Element {
  const now = useSecond();
  const id = () => str(props.node.id);
  const report = createMemo(() => reportOf(props.node.storage));
  const set = createMemo(() => retentionOf(props.node.retention));
  const automatic = () => automaticOn(set(), report());

  // ---------------------------------------------------------- a fresh look, a cleanup now
  // The hub's answer says only that the machine was told: a press is done once the machine's own report has moved on,
  // or it is refused. PressPill lets go of it by itself after 15 seconds (a large folder takes longer); a cleanup's
  // result is still said whenever it comes.
  const live = useAct("Not started");
  const [result, setResult] = createSignal("", { ownedWrite: true });
  let resultTimer: ReturnType<typeof setTimeout> | undefined;
  const out: Partial<Record<Asked, { from: Mark; done: () => void }>> = {};
  const settle = (asked: Asked) => {
    const press = out[asked];
    delete out[asked];
    press?.done();
  };
  /** Sent only on an open line: with it down the app would hold the order and send it later, with nobody watching. */
  const ask = (asked: Asked): Promise<void> | void => {
    if (!lineUp()) return void live.setWhy(NO_LINE);
    return new Promise<void>((done) => {
      clearTimeout(resultTimer);
      setResult("");
      settle(asked);
      const press = { from: markOf(report()), done };
      out[asked] = press;
      void live.act(ASKS[asked], { node: id() }).then((ok) => void (!ok && out[asked] === press && settle(asked)));
    });
  };
  // A refusal goes with its cause: a fresh measure has come, or the line it had none of is back.
  let measured = 0;
  createEffect(() => status()?.line === "open", (up) => void (up && live.why() === NO_LINE && live.setWhy("")));
  createEffect(report, (r) => {
    const { measuredAt } = markOf(r);
    if (measuredAt !== measured) live.setWhy("");
    measured = measuredAt;
    for (const asked of ["refresh", "cleanup"] as const) {
      const press = out[asked];
      if (!press || !answered(asked, press.from, r)) continue;
      settle(asked);
      if (asked === "cleanup" && r?.sweep) {
        setResult(sweepSaid(r.sweep));
        resultTimer = setTimeout(() => setResult(""), RESULT_MS);
      }
    }
  });
  onCleanup(() => {
    clearTimeout(resultTimer);
    settle("refresh");
    settle("cleanup");
  });
  const away = () => !props.online || !props.hubUp;

  // ---------------------------------------------------------- how its cleanup is set
  const own = useAct("Not changed");
  const reset = useAct("Not changed");
  let resetPill: HTMLButtonElement | undefined;
  /** The section whose Reset defaults was pressed from the keyboard's place on it, until its row says all is given back. */
  let pressedIn: HTMLElement | null = null;
  const giveBack = () => {
    pressedIn = resetPill && document.activeElement === resetPill ? resetPill.closest("section") : null;
    return reset.act("node.retention_configure", { node: id(), reset: true }).then((ok) => void (ok || (pressedIn = null)));
  };
  // The button goes as it succeeds: the focus it held goes to the section's first control, never one put elsewhere since.
  createEffect(() => isSet(set()), (any) => {
    const section = pressedIn;
    if (any || !section) return;
    pressedIn = null;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || !at.isConnected) section.querySelector<HTMLElement>("[role=switch]")?.focus({ preventScroll: true });
    });
  });
  /** A row's write: refused, the row goes back and its toast says why (the row's own). */
  const configure = async (args: Record<string, unknown>): Promise<Wrote> => (await own.act("node.retention_configure", { node: id(), ...args })) || own.why() || false;

  const limits = (group: LimitGroup) => (
    <For each={LIMITS.filter((limit) => limit.group === group)}>
      {(limit) => <LChoice name={limit.name} value={limitValue(set()[limit.field])} options={limitOptions(limit, set()[limit.field])} onChange={(v) => configure(limitArgs(limit.field, v))} />}
    </For>
  );

  return (
    <>
      <LSection
        name="Storage"
        class="nsto"
        data={{ "data-storage": id() }}
        note={
          <span class="nsto-note">
            <Show when={report()?.measuredAt}>{(at) => <span class="num">{iso(`Updated ${since(at(), now())}`)}</span>}</Show>
            <Show when={!props.online}>
              <span class="u-chip">Offline</span>
            </Show>
            <Show when={!automatic()}>
              <span class="u-chip">Automatic off</span>
            </Show>
          </span>
        }
      >
        <Show when={report()} fallback={<p class="us-none">No storage report yet</p>}>
          {(r) => <Glance report={r()} now={now()} fresh={!!result()} />}
        </Show>
        {/* Right under the figures they change, over the rows: in reach on a phone however many harnesses there are.
            A machine that is away and never said anything has nothing to press. */}
        <Show when={report() || props.online}>
          <LActs>
            <Show when={report()}>
              <PressPill label="Run cleanup" busy="Cleaning…" disabled={away()} onPress={() => ask("cleanup")} />
            </Show>
            <PressPill label="Refresh" busy="Refreshing…" disabled={away()} onPress={() => ask("refresh")} />
            <span class="u-sr nsto-result" role="status">
              {result()}
            </span>
            <Why why={live.why()} />
          </LActs>
        </Show>
        <Show when={report()}>{(r) => <Parts report={r()} set={set()} />}</Show>
      </LSection>
      <LSection name="Disk cleanup" class="nsto" data={{ "data-retention": id() }} note={props.online ? undefined : "Applies when online"}>
        <LRows>
          <LSwitch name="Automatic cleanup" checked={automatic()} onChange={(enabled) => configure({ enabled })} />
          {limits("size")}
        </LRows>
        <LRows label="Idle">{limits("idle")}</LRows>
        <LRows label="Archived">{limits("archived")}</LRows>
        {/* Under the rows, not in the head: it comes with the first limit set, and never moves the row just pressed. */}
        <Show when={isSet(set())}>
          <LActs>
            <PressPill label="Reset defaults" busy="Resetting…" ref={(b) => (resetPill = b)} onPress={giveBack} />
          </LActs>
        </Show>
        <Why why={reset.why()} />
      </LSection>
    </>
  );
}
