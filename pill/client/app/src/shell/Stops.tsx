// The confirm before something stops: pausing or stopping a project,
// removing a thread or a connection. It reads `lifecycle.preflight` and
// lists what stops with it, and what becomes of the open asks.

import { For, Show, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Dialog, DialogContent } from "@ui-sdk/solid/dialog";
import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { phone } from "../route";
import { read } from "../sync";
import { Ic } from "../ui";
import { stopsRefusal } from "./refusals";

export type StopAction = "pause" | "stop" | "archive" | "remove";
export type StopTarget = { kind: "project"; project: string } | { kind: "thread"; thread: string } | { kind: "connection"; connection: string };

interface Stopping {
  id: string;
  name: string;
}

export interface WhatStops {
  threads: Stopping[];
  routines: Stopping[];
  schedules: Stopping[];
  watches: Stopping[];
  wakes: number;
  asks: Stopping[];
  asks_held: boolean;
}

/** One way to go ahead: its button, and what it sends. */
export interface StopChoice {
  label: string;
  run: () => void;
  /** Shown only when something would stop, or only when nothing would. */
  when?: "any" | "none";
}

const SHOWN = 4;

function Group(props: { title: string; items: Stopping[]; note?: string }): JSX.Element {
  const more = () => props.items.length - SHOWN;
  return (
    <Show when={props.items.length > 0}>
      <section class="stp-g">
        <h2>
          {props.title} <span class="num">{props.items.length}</span>
        </h2>
        <Show when={props.note}>
          <p class="stp-n">{props.note}</p>
        </Show>
        <ul>
          <For each={props.items.slice(0, SHOWN)}>{(s) => <li>{s.name}</li>}</For>
          <Show when={more() > 0}>
            <li class="stp-m">{t("shell.stops.more", { n: String(more()) })}</li>
          </Show>
        </ul>
      </section>
    </Show>
  );
}

/** Whether anything at all would stop. */
export function anyStops(w: WhatStops | undefined): boolean {
  return !!w && (w.threads.length + w.routines.length + w.schedules.length + w.watches.length + w.asks.length + w.wakes > 0);
}

/**
 * What would stop, read from `lifecycle.preflight` and listed by kind, with
 * what becomes of the open asks. For a confirm of its own (Settings) or
 * `StopsDialog`. Told what it read, or `undefined` when the read failed.
 */
export function StopsList(props: { action: StopAction; target: StopTarget; onRead?: (w: WhatStops | undefined) => void }): JSX.Element {
  const [stops, setStops] = createSignal<WhatStops | undefined>(undefined, { ownedWrite: true });
  const [failed, setFailed] = createSignal<string | null>(null, { ownedWrite: true });
  const loading = () => !stops() && !failed();
  onSettled(() => {
    read<WhatStops>("lifecycle.preflight", { action: props.action, target: props.target }).then(
      (w) => {
        setStops(w);
        props.onRead?.(w);
      },
      (err: unknown) => {
        setFailed(stopsRefusal(err));
        props.onRead?.(undefined);
      },
    );
  });
  const asksNote = () => (stops()?.asks_held ? t("shell.stops.held") : t("shell.stops.withdrawn"));
  return (
    <div class="stp-b" aria-busy={loading() ? "true" : "false"}>
      <Show when={failed()}>
        {(why) => (
          <p class="stp-n" role="alert">
            {why()}
          </p>
        )}
      </Show>
      <Show when={stops()}>
        {(w) => (
          <>
            <Show when={!anyStops(w())}>
              <p class="stp-n">{t("shell.stops.nothing")}</p>
            </Show>
            <Group title={t("common.threads")} items={w().threads} />
            <Group title={t("common.routines")} items={w().routines} />
            <Group title={t("shell.stops.schedules")} items={w().schedules} />
            <Group title={t("shell.stops.watches")} items={w().watches} />
            <Group title={t("common.asks")} items={w().asks} note={asksNote()} />
            <Show when={w().wakes > 0}>
              <p class="stp-n">
                {t(w().wakes === 1 ? "shell.stops.wakes.one" : "shell.stops.wakes.many", { n: String(w().wakes) })}
              </p>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

export function StopsDialog(props: {
  action: StopAction;
  target: StopTarget;
  title: string;
  choices: StopChoice[];
  onClose: () => void;
}): JSX.Element {
  const [stops, setStops] = createSignal<WhatStops | undefined>(undefined, { ownedWrite: true });
  const [answered, setAnswered] = createSignal(false, { ownedWrite: true });
  const loading = () => !answered();
  const [busy, setBusy] = createSignal(false);
  const go = (c: StopChoice) => {
    if (busy()) return;
    setBusy(true);
    c.run();
    props.onClose();
  };
  return (
    <Dialog open onOpenChange={(o: boolean) => !o && props.onClose()}>
      <div
        class={{ dlw: true, stpw: true, phw: phone() }}
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
      >
        <DialogContent class="dp stp" inline tabindex="-1" initialFocus="content" aria-labelledby="stp-t">
          <header class="nph">
            <h1 id="stp-t">{props.title}</h1>
            <button type="button" class="ib" aria-label={t("common.close")} onClick={() => props.onClose()}>
              <Ic i="i-x" />
            </button>
          </header>
          <StopsList
            action={props.action}
            target={props.target}
            onRead={(w) => {
              setStops(w);
              setAnswered(true);
            }}
          />
          <footer class="stp-a">
            <button type="button" class="btn" onClick={() => props.onClose()}>
              {t("common.cancel")}
            </button>
            <For each={props.choices.filter((c) => !c.when || (c.when === "any") === anyStops(stops()))}>
              {(c, i) => (
                <button type="button" class={i() === 0 ? "btn pri" : "btn"} disabled={busy() || loading()} onClick={() => go(c)}>
                  {c.label}
                </button>
              )}
            </For>
          </footer>
        </DialogContent>
      </div>
    </Dialog>
  );
}
