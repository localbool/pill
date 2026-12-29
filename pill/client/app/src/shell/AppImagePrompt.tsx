// "Pill isn't in Applications": the card on Home that adds Pill's AppImage to a Linux desktop's applications menu
// (`desktopAppImage.ts`; the shell's half is `pill/desktop/src/appimage.rs`). In Home's own flow, never a toast: one
// that stays stands over Home's controls. Under "Set up Pill" while that shows, else first; on the phone's frame between
// the list and the dock. Fetched after the first screen, in the AppImage alone (`appImageHome.tsx`).
//
// It comes up by itself, so only when nothing is in the way: the setup guide closed, the first sync settled, no sheet
// open, nobody typing or pressing (`whatsNewHeld`; the card moves the page down, and must never arrive under a press),
// and no update of the app said or under way. It takes no focus and is announced once. × asks once more in a week, and
// is final the second time; the shell keeps that.
//
// Pressed here, the add restarts Pill by itself only where that interrupts nothing; else `Restart` waits for a press,
// and asks first while threads run on this computer. Settings has the same steps (`useAppImageSteps`).

import { Show, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { lessMotion } from "../appearance/motion";
import { guideDecided } from "../onboarding/host";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import { place } from "../route";
import { Confirm } from "../settings/Overlay";
import type { Stops } from "../settings/Overlay";
import { useRowsLoaded } from "../sync";
import { TOAST_ACTION_MS } from "../kit/say";
import { toast } from "../kit/Toast";
import { Ic, str } from "../ui";
import { announce } from "./Announcer";
import { appImage, setRestartSoon } from "./appImage";
import { askAppImage } from "./appImageShell";
import { addedToast, addingPct, cardStands, cardTitle, promptLine, promptable, reasonWords, restartsAlone } from "./desktopAppImage";
import type { AppImageState } from "./desktopAppImage";
import { underWay } from "./desktopUpdater";
import { syncSettled, useSteady } from "./hub";
import { desktopUpdate, holdNow, updateCardUp } from "./Update";
import { whatsNewHeld } from "./WhatsNew";
import { desktopMode } from "./workspace";

/**
 * What stops while Pill restarts: the threads this app's own hub runs, which resume after. Until they are `read`, still
 * being looked up: never "Nothing else stops." of threads not known yet.
 */
export const restartStops = (titles: string[], read: boolean): Stops => ({ groups: [{ name: t("panels.appImage.running"), items: titles, n: titles.length, note: t("panels.appImage.resume") }], busy: !read });

export interface AppImageSteps {
  add: () => void;
  /** Asks first while threads run on this computer. */
  restart: () => void;
  /** What was pressed here restarts nothing any more. */
  forget: () => void;
  /** Threads run on this computer, or it is not known yet whether any do. */
  interrupts: () => boolean;
  /** Neither can be pressed now: an update of the app is under way, or one of these was just asked. */
  waits: () => boolean;
  /** `Restart Pill?`, where the steps are drawn. */
  confirm: () => JSX.Element;
}

/** The add and the restart, for the part of the page they are pressed on: it goes, and nothing restarts by itself. */
export function useAppImageSteps(): AppImageSteps {
  // Another device's hub goes on without this app: its threads do not count.
  const local = () => desktopMode() === "local";
  const running = useRowsLoaded("thread", () => (local() ? { kind: "thread", where: { state: "running" } } : null));
  const interrupts = () => local() && (!running.loaded() || running.rows().length > 0);
  const [asking, setAsking] = createSignal(false, { ownedWrite: true });
  const [sent, setSent] = createSignal(false, { ownedWrite: true });
  const steer = async (ask: Parameters<typeof askAppImage>[0]): Promise<AppImageState | null> => {
    if (untrack(sent)) return null;
    setSent(true);
    const s = await askAppImage(ask);
    setSent(false);
    if (!s) toast({ text: t("panels.appImage.why.other"), tone: "fault" });
    return s;
  };
  /** The add asked for here: `asked` until the shell has begun it. */
  let mine: "" | "asked" | "adding" = "";
  const over = () => {
    mine = "";
    setRestartSoon(false);
  };
  const add = async () => {
    mine = "asked";
    setRestartSoon(true);
    await steer((a) => a.add());
    if (mine !== "asked") return;
    if (untrack(appImage)?.state === "adding") mine = "adding";
    else over();
  };
  const go = async () => {
    await steer((a) => a.restart());
    setAsking(false);
    setRestartSoon(false);
  };
  createEffect(
    () => appImage()?.state,
    (now) => {
      if (!mine) return;
      if (now === "adding") mine = "adding";
      else if (now === "restart_pending") {
        // Pill opens again from a file on this computer: no network needed.
        if (!restartsAlone({ interrupts: untrack(interrupts), held: holdNow("", { guard: false, focus: true, network: false }) })) return over();
        mine = "";
        void go();
      } else if (mine === "adding") over();
    },
  );
  // Left, on Home or in Settings: an update of the app waits for this restart no more.
  const forget = () => void (mine && over());
  onCleanup(forget);
  return {
    add: () => void add(),
    restart: () => (interrupts() ? void setAsking(true) : void go()),
    forget,
    interrupts,
    waits: () => sent() || !!appImage()?.busy || underWay(desktopUpdate()),
    confirm: () => (
      <Confirm
        open={asking()}
        title={t("panels.appImage.restartTitle")}
        lead={t("panels.appImage.restartLead")}
        ok={t("panels.appImage.restart")}
        stops={restartStops(running.rows().map((r) => str(r.title) || t("panels.appImage.untitled")), running.loaded())}
        busy={sent()}
        onOk={() => void go()}
        onCancel={() => setAsking(false)}
      />
    ),
  };
}

/** Up since it came up on Home, on whichever screen the person is; and closed by them, for as long as this page lasts. */
const [up, setUp] = createSignal(false, { ownedWrite: true });
let closed = false;

/** How often a card kept waiting asks whether the page is free. */
const ASK_MS = 1_000;
/** The card fades, and then the page closes up over it (`appimage.css`). */
const LEAVES_MS = 340;

/** After the restart (or where the AppImage was in its place already), said once. Draws nothing of its own. */
export function AppImageNotice(): JSX.Element {
  const settled = useSteady(syncSettled);
  createEffect(
    () => (settled() && appImage()?.just_added ? appImage() : null),
    (s) => {
      if (!s) return;
      toast({ id: "app-image", ...addedToast(s), icon: "i-check", duration: TOAST_ACTION_MS, data: { appimage: "added" } });
      void askAppImage((a) => a.ackNotice());
    },
  );
  return null;
}

/** The card, where Home draws it; `compact` is the phone's frame. */
export function AppImagePrompt(props: { compact?: boolean } = {}): JSX.Element {
  const steady = useSteady(syncSettled);
  const free = () => steady() && guideDecided() && place().screen.kind !== "onboarding" && !updateCardUp() && !["downloading", "verifying", "ready", "restarting"].includes(desktopUpdate()?.phase ?? "");
  createEffect(
    () => !up() && free() && promptable(appImage()),
    (may) => {
      if (!may || closed) return;
      const tryNow = () => {
        if (whatsNewHeld() || document.visibilityState === "hidden") return false;
        setUp(true);
        announce(cardTitle(appImage()?.state ?? "not_added"));
        return true;
      };
      if (tryNow()) return;
      const timer = setInterval(() => tryNow() && clearInterval(timer), ASK_MS);
      return () => clearInterval(timer);
    },
  );
  // Added elsewhere, or the prompt turned off in Settings: it has nothing left to say.
  createEffect(
    () => up() && !!appImage() && !cardStands(appImage()),
    (over) => void (over && setUp(false)),
  );
  // Drawn a moment longer than it is up: it fades, then the page closes up.
  const [drawn, setDrawn] = createSignal<"" | "in" | "out">("", { ownedWrite: true });
  createEffect(up, (now) => {
    if (now) return void setDrawn("in");
    if (!untrack(drawn)) return;
    if (lessMotion()) return void setDrawn("");
    setDrawn("out");
    const timer = setTimeout(() => setDrawn(""), LEAVES_MS);
    return () => clearTimeout(timer);
  });
  return (
    <Show when={drawn() && appImage()}>
      <Card leaving={drawn() === "out"} compact={props.compact} />
    </Show>
  );
}

function Card(props: { leaving: boolean; compact?: boolean }): JSX.Element {
  const steps = useAppImageSteps();
  // As it was when it closed, while it fades: never the next state's words.
  let last = appImage()!;
  const s = (): AppImageState => (props.leaving ? last : (last = appImage() ?? last));
  const state = () => s().state;
  const moving = () => state() === "adding" || state() === "restarting";
  const failed = () => state() === "error";
  const line = () => (failed() ? reasonWords(s()) : state() === "restart_pending" ? t("panels.appImage.restartToFinish") : state() === "restarting" ? "" : promptLine(s(), steps.interrupts()));
  const pct = () => (state() === "adding" ? addingPct(s()) : null);
  let card: HTMLElement | undefined;
  const close = (mode: "later" | "never") => {
    closed = true;
    steps.forget();
    // × over a copy under way, or done, hides the card and nothing else.
    const asks = state() === "not_added" || failed();
    setUp(false);
    if (asks) void askAppImage((a) => a.dismiss(mode));
  };
  // A press takes its own button away as the add moves. The focus it had goes to the card while it works, never to ×,
  // which a second press of the key would close it by; and from there to the next step's button. It is taken from
  // nowhere else.
  let had = false;
  createEffect(state, (now, before) => {
    if (before === undefined || now === before) return;
    if (now === "restart_pending" || now === "error") announce(now === "error" ? t("panels.appImage.said", { title: cardTitle(now), why: untrack(line) }) : cardTitle(now));
    if (!had) return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && at !== card) return;
      (card?.querySelector<HTMLElement>(".aip-a > button:not(:disabled)") ?? card)?.focus({ preventScroll: true });
    });
  });
  return (
    <>
      <section
        ref={(el) => (card = el)}
        class={{ aip: true, "aip-phn": !!props.compact }}
        data-appimage={state()}
        data-out={props.leaving ? "" : undefined}
        inert={props.leaving ? true : undefined}
        aria-labelledby="aip-t"
        tabindex="-1"
        onFocusIn={() => (had = true)}
        onFocusOut={(e) => {
          if (e.relatedTarget) had = false;
        }}
      >
        <div class="aip-w">
          <div class="aip-c">
            <div class="aip-t">
              <h2 id="aip-t">{cardTitle(state())}</h2>
              <Show when={line()}>{(l) => <p class={failed() ? "aip-s fault" : "aip-s"}>{l()}</p>}</Show>
            </div>
            <Show when={moving()}>
              <span
                class={pct() === null ? "aip-bar ind" : "aip-bar"}
                role="progressbar"
                aria-labelledby="aip-t"
                aria-valuemin={pct() === null ? undefined : "0"}
                aria-valuemax={pct() === null ? undefined : "100"}
                aria-valuenow={pct() === null ? undefined : String(pct())}
              >
                <span style={pct() === null ? undefined : { width: `${pct()}%` }} />
              </span>
            </Show>
            <Show when={!moving()}>
              <div class="aip-a">
                <Show
                  when={state() === "restart_pending"}
                  fallback={
                    <button type="button" class="u-btn pri" disabled={steps.waits()} onClick={() => steps.add()}>
                      {t(failed() ? "panels.appImage.retry" : "panels.appImage.add")}
                    </button>
                  }
                >
                  <button type="button" class="u-btn pri" disabled={steps.waits()} onClick={() => steps.restart()}>
                    {t("panels.appImage.restart")}
                  </button>
                </Show>
                <Show when={state() === "not_added"}>
                  <button type="button" class="u-btn quiet" onClick={() => close("never")}>
                    {t("panels.appImage.dontAsk")}
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={state() !== "restarting"}>
              <button type="button" class="u-ib aip-x" aria-label={t("common.close")} title={t("common.close")} onClick={() => close("later")}>
                <Ic i="i-x" class="u-ic" />
              </button>
            </Show>
          </div>
        </div>
      </section>
      {/* Beside the card, never in it: a container is what is fixed in it stands by, in some WebKits. */}
      {steps.confirm()}
    </>
  );
}
