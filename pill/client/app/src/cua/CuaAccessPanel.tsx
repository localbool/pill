// Computer use access on one machine (CU spec 3.6 and 6; CUA Slice 6B): the one panel drawn wherever the member sets
// computer use up from outside Settings. A `computer_use` ask in Inbox and its card in a thread (`ComputerUsePart.tsx`),
// and the thread's recovery card (`Thread.tsx`, `.cua-rc`), read the same machine row and say the same words.
//
// One phase at a time (`access.ts`): off ("Turn on computer use"), access missing (the shared permission rows,
// `PermissionRow.tsx`, each with the press the machine says it can take), a grant waiting for a restart ("Restart
// computer use"), an error the machine said, checking, ready, offline, and a machine not known here. While it is drawn
// and something can still change (and on an ask while it is ready, so the record answers it), the machine is asked
// for a fresh report every 5 seconds and when the window gets the focus back (the return from System Settings): only
// while the hub's line is open, the page is in sight and the machine has reported once, and once a few seconds for a
// machine however many panels show it.
//
// Never red but for an error the machine said; no dots, no mid-dots; Machine, never node, in every word it says.

import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { send, status, useHealth, useRow } from "../sync";
import { go, settingsAt } from "../route";
import { Ic, str } from "../ui";
import type { Machine } from "../kit/permission";
import { plainWords } from "../shell/refusals";
import { PermissionList } from "../settings/PermissionRow";
import type { PermissionItem } from "../settings/PermissionRow";
import { PressPill } from "../settings/Form";
import { ASKED_LINE, CUA_ACT, DRIVER_FALLBACK, RECHECK_MS, RESTART_LINE, TRY_AGAIN_TEXT, accessLead, accessPhase, accessRows, driverError, keepsChecking, phaseHead, phaseLine } from "./access";
import type { CuaPhase } from "./access";
import "./cua-access.css";

export interface CuaAccessPanelProps {
  /** The machine, by its node id. */
  node: string | null | undefined;
  /** Where it is drawn: an ask (Inbox, its card in a thread) or the thread's recovery card. */
  mode: "ask" | "recovery";
  /** Permissions the ask names beyond those computer use always needs. */
  extra?: readonly string[];
  /** Read only here (an ask that cannot be answered now): the state and the rows, no button. */
  readOnly?: boolean;
  /** The machine is this computer: never named in the words. */
  here?: boolean;
  /** The recovery card's thread: "Ask the agent to try again" sends it a message. */
  thread?: string | null;
  /** The title's heading level. */
  heading?: "h3" | "h4";
  /** The thread's own message, sent: the recovery card leaves. */
  onTriedAgain?: () => void;
  /** Its own id prefix, for the title's id. */
  id: string;
}

const reasonOf = (a: unknown): string => str((a as { reason?: unknown } | null | undefined)?.reason);

/** A command's answer: taken, or refused with the hub's reason. Nothing sent reads as refused. */
function answerOf(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; reason?: unknown }> {
  const sent = send(name, args)?.answer as Promise<{ ok: boolean; reason?: unknown }> | undefined;
  return sent ?? Promise.resolve({ ok: false });
}

/** When each machine was last asked for a fresh report, from any panel: one ask in a few seconds a machine. */
const lastAsked = new Map<string, number>();

/** Asks a machine for a fresh report, unless it was asked within `within` ms. Its answer says nothing here. */
function askFresh(node: string, within: number): void {
  const now = Date.now();
  if (!node || now - (lastAsked.get(node) ?? 0) < within) return;
  lastAsked.set(node, now);
  void answerOf("node.cua_refresh", { node }).catch(() => undefined);
}

/** The machine's computer use, set up from here: its state, its rows and the one action for it. */
export function CuaAccessPanel(props: CuaAccessPanelProps): JSX.Element {
  const n = useRow("node", () => props.node || null);
  const health = useHealth();
  // Connected, as the hub's health says. Before the health row is read the machine is taken as connected, so the
  // panel never flashes "offline" on its way in.
  const online = () => {
    const places = (health()?.places as Row[] | undefined) ?? null;
    if (!places) return true;
    return places.some((x) => x.kind === "node" && str(x.id) === str(props.node) && x.up === true);
  };
  const extra = () => props.extra ?? [];
  // A machine named but its row not read yet is still being checked; one with no row at all is not known here.
  const row = () => (props.node ? n() : null) as Row | null | undefined;
  const phase = createMemo((): CuaPhase => accessPhase(row(), online(), extra()));
  const name = () => str(n()?.name);
  const machine = (): Machine => ({ name: name() || "this machine", os: str(n()?.os), here: !!props.here });
  const head = createMemo(() => phaseHead(phase(), name(), !!props.here));
  const line = () => {
    const p = phase();
    if (p === "driver_error") return plainWords(driverError(row()), DRIVER_FALLBACK);
    return phaseLine(p, name());
  };
  const live = () => !props.readOnly;

  // ── Asking the machine for a fresh report (CU 6.5) ──
  const checking = createMemo(() => live() && online() && !!str(props.node) && keepsChecking(phase(), props.mode));
  const fresh = (within: number) => {
    const id = str(props.node);
    // Only on a line that is open (an ask kept in the outbox would all go at once on reconnect), a page in sight, and a
    // machine that has said its computer use once (the record refuses a look before that).
    if (status()?.line !== "open" || (typeof document !== "undefined" && document.visibilityState === "hidden") || !n()?.computer_use) return;
    askFresh(id, within);
  };
  createEffect(checking, (on) => {
    if (!on || typeof window === "undefined") return;
    fresh(1000);
    const every = setInterval(() => fresh(RECHECK_MS - 500), RECHECK_MS);
    const back = () => fresh(1000);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  });

  // ── The rows: one per required permission, and each the ask names ──
  // Why a press was refused, kept with the state its row had then: a row whose state moves on lets it go.
  const [rowWhy, setRowWhy] = createSignal<ReadonlyMap<string, { why: string; state: string }>>(new Map(), { ownedWrite: true });
  const stateOf = (id: string) => str((((row()?.computer_use as Row | undefined)?.permissions as Row | undefined)?.items as Row[] | undefined)?.find((p) => str(p.name) === id)?.state);
  const shown = createMemo(() => {
    const r = row();
    const on = (r?.cua as Row | undefined)?.enabled !== false;
    return accessRows(r, extra(), machine(), on);
  });
  const rows = createMemo((): PermissionItem[] =>
    shown().map((r) => {
      const said = rowWhy().get(r.id);
      return {
        id: r.id,
        name: r.name,
        says: r.says,
        detail: [r.asked ? ASKED_LINE : "", r.detail].filter(Boolean).join(". ") || undefined,
        why: said && said.state === stateOf(r.id) ? said.why : undefined,
        onPress:
          r.press && live() && online()
            ? () => {
                const kind = r.press!;
                const was = stateOf(r.id);
                const fallback = kind === "node.cua_permission_open" ? "Couldn't open System Settings" : "Couldn't ask for access";
                const say = (why: string) =>
                  setRowWhy((had) => {
                    const next = new Map(had);
                    if (why) next.set(r.id, { why, state: was });
                    else next.delete(r.id);
                    return next;
                  });
                // Returned to the pill, which reads "Opened" or "Asked" once the machine took it.
                return answerOf(kind, { node: str(props.node), permission: r.id }).then(
                  (a) => {
                    say(a.ok ? "" : plainWords(reasonOf(a), fallback));
                    if (a.ok) fresh(1000);
                  },
                  () => say(fallback),
                );
              }
            : undefined,
      };
    }),
  );
  const shownRows = () => {
    const p = phase();
    return p === "needs" || p === "restart" || p === "checking" ? rows() : [];
  };
  const lead = () => (live() ? accessLead(shown().filter((r) => rows().some((x) => x.id === r.id && x.onPress)), machine(), str((n()?.computer_use as Row | undefined)?.host_app_name)) : "");
  // Said once to a screen reader as it changes (CU 9.2): the title, and each row's name and word.
  const said = () => [head().title, ...shownRows().map((r) => `${r.name}: ${r.says.word}`)].join(". ");

  // ── The one action, by phase ──
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  createEffect(phase, () => void setWhy(""));
  const act = (cmd: string, args: Record<string, unknown>, fallback: string) => {
    setWhy("");
    return answerOf(cmd, args).then(
      (a) => {
        if (!a.ok) setWhy(plainWords(reasonOf(a), fallback));
        else fresh(1000);
        return a.ok;
      },
      () => (setWhy(fallback), false),
    );
  };
  const turnOn = () => act("node.cua_configure", { node: str(props.node), enabled: true }, "Not turned on");
  // Restart reads "Restarting" until the machine says it started again (its generation) or the phase moves on (CU
  // 8.3, 10.5), or for at most the pill's own 15 seconds.
  let restarted: (() => void) | null = null;
  const generation = () => Number((n()?.computer_use as Row | undefined)?.generation ?? 0);
  // Keyed by its words: a report that changes neither (a fresh look every few seconds) lets nothing go.
  createEffect(
    () => `${generation()}|${phase()}`,
    () => {
      restarted?.();
      restarted = null;
    },
  );
  onCleanup(() => restarted?.());
  const restart = () =>
    act("node.cua_restart", { node: str(props.node) }, "Not restarted").then((ok) =>
      ok ? new Promise<void>((done) => (restarted = done)) : undefined,
    );
  const tryAgain = () => {
    const t = str(props.thread);
    if (!t) return;
    setWhy("");
    return answerOf("thread.send", { thread: t, text: TRY_AGAIN_TEXT }).then(
      (a) => {
        if (!a.ok) return void setWhy(plainWords(reasonOf(a), "Not sent"));
        props.onTriedAgain?.();
      },
      () => setWhy("Not sent"),
    );
  };
  const settingsLink = () => !!str(props.node) && phase() !== "unknown";

  // ── Focus (CU 9.4): a press that takes its own button away leaves the focus on the panel's title ──
  let root: HTMLDivElement | undefined;
  let title: HTMLHeadingElement | undefined;
  let held = false;
  const onFocusIn = () => (held = true);
  // Let go once the focus leaves for somewhere else: another control, or (no new target) a click on text while the
  // control that had it is still on the page. A button taken away is no longer connected: that is the case kept. So is
  // the window losing the focus (another app, another tab): the document has none then, and it comes back to the panel.
  const onFocusOut = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to ? !!root && !root.contains(to) : !!(e.target as Node | null)?.isConnected && document.hasFocus()) held = false;
  };
  createEffect(phase, () => {
    if (!held || typeof requestAnimationFrame === "undefined") return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      // Only where the focus was dropped: never taken from wherever the member has put it since.
      if (held && (!at || at === document.body)) title?.focus({ preventScroll: true });
    });
  });

  const H = (p: { children: JSX.Element }) =>
    props.heading === "h4" ? (
      <h4 class="cua-ap-t" id={`${props.id}-t`} tabindex="-1" ref={(el: HTMLHeadingElement) => (title = el)}>
        {p.children}
      </h4>
    ) : (
      <h3 class="cua-ap-t" id={`${props.id}-t`} tabindex="-1" ref={(el: HTMLHeadingElement) => (title = el)}>
        {p.children}
      </h3>
    );

  return (
    <div
      class="cua-ap"
      data-phase={phase()}
      data-mode={props.mode}
      data-node={str(props.node) || undefined}
      role="group"
      aria-labelledby={`${props.id}-t`}
      ref={(el: HTMLDivElement) => (root = el)}
      onFocusIn={onFocusIn}
      onFocusOut={onFocusOut}
    >
      <div class="cua-ap-h">
        <Ic i={head().icon} class={head().fault ? "ic s cua-ap-m cua-ap-flt" : "ic s cua-ap-m"} />
        <H>{head().title}</H>
      </div>
      <span class="u-sr" role="status" aria-live="polite">
        {said()}
      </span>
      <div class="cua-ap-b">
        <Show when={line()}>
          <p class={phase() === "driver_error" ? "cua-ap-l why" : "cua-ap-l"}>{line()}</p>
        </Show>
        <Show when={shownRows().length > 0}>
          <PermissionList class="cua-ap-perms" label={`Computer use permissions on ${machine().name}`} lead={lead()} items={shownRows()} />
        </Show>
        <Show when={phase() === "restart"}>
          <p class="cua-ap-l">{RESTART_LINE}</p>
        </Show>
        <Show when={live() && (phase() === "off" || phase() === "restart" || phase() === "driver_error" || (phase() === "ready" && props.mode === "recovery" && !!str(props.thread)))}>
          <div class="cua-ap-acts">
            <Show when={phase() === "off"}>
              <PressPill class="pri" label={CUA_ACT.turnOn} busy={CUA_ACT.turningOn} onPress={turnOn} />
            </Show>
            <Show when={phase() === "restart" || phase() === "driver_error"}>
              <PressPill class="pri" label={CUA_ACT.restart} busy={CUA_ACT.restarting} onPress={restart} />
            </Show>
            <Show when={phase() === "ready" && props.mode === "recovery"}>
              <PressPill class="pri" label={CUA_ACT.tryAgain} busy={CUA_ACT.sending} onPress={tryAgain} />
            </Show>
          </div>
        </Show>
        <Show when={why()}>
          <p class="cua-ap-why" role="alert">
            <Ic i="i-fault" class="ic s" />
            <span>{why()}</span>
          </p>
        </Show>
        <Show when={settingsLink()}>
          <button type="button" class="lk cua-ap-lk" onClick={() => go(settingsAt("places", str(props.node), "computer-use"))}>
            {CUA_ACT.settings}
          </button>
        </Show>
      </div>
    </div>
  );
}
