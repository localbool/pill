// What a person can do to a routine, the same from its row in the list and from its own page: run it now, pause or
// resume it, change it, copy it, try it without doing anything, remove it. One hook holds the presses, one part draws
// the two questions (Test run, Remove); the list and the page draw the menu.
//
// Test run. The hub's `routine.test` moves a routine onto test and leaves it there: its schedule goes on and every run
// is only logged, so a live routine quietly does nothing until someone turns it on again. Here a test is one run: the
// routine goes on test, runs once, and is put back as it was (`testRun.ts`). Staying on test is a choice the sheet
// offers, off to start, and the list and the page say so for as long as it lasts (`standing.ts`, "On test").
//
// Duplicate and that Test run are offered only where the hub says `feat:routines_ux_v2`. Elsewhere, and for a routine
// that cannot be put back unnoticed (`testsOnce`), the page has the test there was before, "Test without running": on
// test until it is resumed.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Json, Row } from "@pill/sync";
import { hasFeature } from "../features";
import { useAct } from "../settings/Form";
import { sendSaid } from "../shell/sendSaid";
import { send, status } from "../sync";
import { Ic, iso, str } from "../ui";
import { Btn } from "../kit/Button";
import { Toggle } from "../kit/Field";
import type { MenuLine } from "../kit/Menu";
import { Confirm, Sheet } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { formHolds } from "./target";
import { GATHERING, STARTING, compared, testRun } from "./testRun";
import { hubText, put } from "./words";
import type { Names } from "./words";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/jobs";

export type Act = "run" | "pause" | "resume" | "edit" | "duplicate" | "test" | "remove";

/** Whether the form can change what a routine does: a wake or a script (one that reads or reports is not the form's). */
export const changeable = (r: Row): boolean => {
  const k = str(((r.does ?? {}) as Row).kind);
  return k === "turn" || k === "script";
};

/** Whether a program is kept running to set it off, while it is on: its watcher, or an integration's trigger. */
const watched = (r: Row): boolean => {
  const k = str(((r.when ?? {}) as Row).kind);
  return r.state === "on" && (k === "watch" || k === "integration_trigger");
};

/**
 * Whether a test of it can be one run that is then undone. The hub starts a wake's or a script's run as it answers
 * `routine.run_now`, on test for good, so the routine can go straight back. One that files what it reads is started a
 * moment later by the hub's reader, as the routine stands by then: put back at once, that test would run for real. And
 * one a program sets off while it is on: test stops that program and going back starts it afresh, so what it prints as
 * it starts would be a real run. Paused, its program is not running and is not started.
 */
export const testsOnce = (r: Row): boolean => hasFeature("routines_ux_v2") && changeable(r) && !watched(r);

/** Whether it is offered a copy: the form makes it, so only one the form holds all of. */
export const copies = (r: Row): boolean => hasFeature("routines_ux_v2") && changeable(r) && formHolds(r);

/** The menu's rows. The page has Run now, Edit and the switch in sight, so its menu holds the rest. */
export function actLines(r: Row, at: "list" | "page"): MenuLine[] {
  const own = changeable(r);
  const list = at === "list";
  const test: MenuLine[] =
    r.state === "test" ? [] : testsOnce(r) ? [{ value: "test", label: t("jobs.screen.testRun"), icon: "i-pass", disabled: !!r.running }] : list ? [] : [{ value: "stay", label: t("jobs.screen.testWithoutRunning"), icon: "i-pass" }];
  const groups: MenuLine[][] = [
    list
      ? [
          { value: "run", label: t("jobs.screen.runNow"), icon: "i-play", disabled: !!r.running },
          r.state === "on" ? { value: "pause", label: t("jobs.screen.pause"), icon: "i-pause" } : { value: "resume", label: t("jobs.screen.resume"), icon: "i-power" },
        ]
      : [],
    [...(list && own ? [{ value: "edit", label: t("jobs.screen.edit"), icon: "i-edit" }] : []), ...(copies(r) ? [{ value: "duplicate", label: t("jobs.screen.duplicate"), icon: "i-copy" }] : []), ...test],
    [{ value: "remove", label: t("jobs.screen.removeRoutine"), icon: "i-trash", danger: true }],
  ];
  return groups.filter((g) => g.length).flatMap((g, i): MenuLine[] => (i ? ["-", ...g] : g));
}

/**
 * Why a press was refused, as it is drawn: `useAct` takes its fallback once, so it is given the fallback's key, said here
 * in the language spoken now.
 */
export const whySaid = (why: string, fallback: "jobs.screen.notRemoved" | "jobs.screen.notRun" | "jobs.screen.notDone" | "jobs.screen.notSaved" | "jobs.screen.notMade"): string => (why === fallback ? t(fallback) : why);

export interface ActsHost {
  edit: (r: Row) => void;
  duplicate: (r: Row) => void;
  /** The page's "Test without running": on test until it is resumed. */
  stayOnTest?: (r: Row) => void;
  /** Once it is removed: the page goes back to the list; the list has nothing to do. */
  removed?: () => void;
}

export interface Asking {
  what: "test" | "remove";
  r: Row;
}

/** The presses, and the question one of them asks first. */
export function useActs(host: ActsHost): { press: (v: string, r: Row) => void; asking: () => Asking | null; close: () => void; removed: () => void } {
  const [asking, setAsking] = createSignal<Asking | null>(null, { ownedWrite: true });
  const press = (v: string, r: Row) => {
    const routine = { routine: str(r.id) } as Record<string, Json>;
    if (v === "run") {
      if (r.running) toast(t("jobs.screen.running"));
      else void sendSaid("routine.run_now", routine, t("jobs.screen.notRun"));
    } else if (v === "pause") void sendSaid("routine.turn_off", routine, t("jobs.screen.notPaused"));
    else if (v === "resume") void sendSaid("routine.turn_on", routine, t("jobs.screen.notResumed"));
    else if (v === "edit") host.edit(r);
    // Asked again here: a menu may still be open as its hub stops offering what it lists.
    else if (v === "duplicate") copies(r) && host.duplicate(r);
    else if (v === "stay") host.stayOnTest?.(r);
    else if (v === "remove" || (v === "test" && testsOnce(r))) setAsking({ what: v, r });
  };
  return { press, asking, close: () => void setAsking(null), removed: () => (setAsking(null), host.removed?.()) };
}

/** The questions, drawn once a screen: `now` reads the routine as it is while one is asked. */
export function ActSheets(props: { asking: Asking | null; now: (id: string) => Row | undefined; names: Names; close: () => void; removed: () => void; quiet?: boolean }): JSX.Element {
  const r = (): Row => {
    const a = props.asking;
    return a ? (props.now(str(a.r.id)) ?? a.r) : ({} as Row);
  };
  const rm = useAct("jobs.screen.notRemoved", (why) => hubText(why));
  // Its own memo: the sheet starts afresh as it opens, never as the routine's row changes under it (a test changes it).
  const testing = createMemo(() => props.asking?.what === "test" && testsOnce(r()));
  const close = () => {
    rm.setWhy("");
    props.close();
  };
  const remove = async () => {
    if (rm.busy()) return;
    if (await rm.act("routine.remove", { routine: str(r().id) })) props.removed();
  };
  return (
    <>
      <TestSheet open={testing()} r={r()} names={props.names} close={props.close} quiet={props.quiet} />
      <Confirm
        open={props.asking?.what === "remove"}
        title={t("jobs.screen.removeAsk")}
        lead={str(r().name) ? t("jobs.screen.removeLead", { name: str(r().name) }) : t("jobs.screen.removeLeadThis")}
        ok={t("jobs.screen.removeRoutine")}
        danger
        busy={rm.busy()}
        why={whySaid(rm.why(), "jobs.screen.notRemoved")}
        onOk={() => void remove()}
        onCancel={close}
      />
    </>
  );
}

function TestSheet(props: { open: boolean; r: Row; names: Names; close: () => void; quiet?: boolean }): JSX.Element {
  const [stay, setStay] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  // The routine as it was asked about: the test changes it under the sheet, whose rows would come and go with it.
  const [asked, setAsked] = createSignal<Row | null>(null, { ownedWrite: true });
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setAsked(null);
      setStay(false);
      setWhy("");
    },
  );
  // Nothing went wrong: its next run comes first.
  const waits = () => why() === STARTING() || why() === GATHERING();
  const run = async () => {
    if (busy()) return;
    const r = props.r;
    const [routine, name] = [str(r.id), str(r.name)];
    setAsked(r);
    setBusy(true);
    setWhy("");
    const failed = await testRun(r, stay(), { send, once: testsOnce, online: () => status()?.line === "open" });
    setBusy(false);
    // Closed meanwhile, or up for another routine: what went wrong is still said, and that one is left open.
    const here = props.open && str(props.r.id) === routine;
    if (failed) {
      setAsked(null);
      return void (here ? setWhy(failed) : toast({ text: failed, subtitle: name }));
    }
    if (here) props.close();
    // Its page draws the run in its list; elsewhere nothing shows it.
    if (!props.quiet) toast({ text: t("jobs.screen.testLogged"), subtitle: name });
  };
  return (
    <Sheet
      open={props.open}
      title={t("jobs.screen.testRun")}
      onClose={props.close}
      class="rt-test"
      initialFocus=".rt-test-go"
      foot={
        <>
          {/* Once it is sent there is nothing left to cancel. */}
          <Btn onClick={props.close} disabled={busy()}>
            {t("jobs.screen.cancel")}
          </Btn>
          <Btn kind="pri" class="rt-test-go" aria-busy={busy() ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => void run()}>
            {t("jobs.screen.testRun")}
          </Btn>
        </>
      }
    >
      <table class="rt-cmp">
        <thead>
          <tr>
            {/* From the list, nothing else in sight says whose this is. */}
            <td>
              <span class="rt-1l" title={put(props.r.name) || undefined}>
                {put(props.r.name)}
              </span>
            </td>
            <th scope="col">{t("jobs.screen.runNow")}</th>
            <th scope="col">{t("jobs.screen.testRun")}</th>
          </tr>
        </thead>
        <tbody>
          <For each={compared(asked() ?? props.r, stay(), props.names)} keyed={(x) => x.label}>
            {(x) => (
              <tr>
                <th scope="row">{iso(x().label)}</th>
                <td>{iso(x().run)}</td>
                <td>{iso(x().test)}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <Toggle label={t("jobs.screen.stayOnTest")} hint={t("jobs.screen.stayHint")} checked={stay()} disabled={busy()} onChange={setStay} />
      <Show when={why()}>
        <p class={waits() ? "u-note" : "u-note fault"} role="alert">
          <Ic i={waits() ? "i-clock" : "i-fault"} class="u-ic" />
          <span>{why()}</span>
        </p>
      </Show>
    </Sheet>
  );
}
