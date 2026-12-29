// Settings → General, "Menu bar & shortcut": the desktop app's Menu Bar companion and its global quick-capture
// shortcut (`pill/desktop/src/tray.rs`, `hotkey.rs`), both off until turned on here. Drawn only in a desktop shell that
// has them (`companionApi`); nowhere else, so the web, a PWA and the phones show nothing of it.
//
// Rows: Menu bar, Close to menu bar (with the Menu bar on), Global shortcut, Shortcut key (the recorder, a borderless
// value like the section's other choices: `Press keys…` while it listens, the keys as plain glyphs, a quiet Clear and,
// when not the recommended keys, Reset; a conflict said at once with who has the keys, and keys macOS 15.0–15.1 refuses
// for want of ⌘ or ⌃ said as `Requires ⌘ or ⌃`) and Shortcut action (Quick-Capture or Summon Pill). A row's line is
// said only when something needs saying: what the switch or the keys show already is never said again.

import { For, Show, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { LChoice, LSwitch, LWords, uid } from "./Form";
import { Ic } from "../ui";
import type { Wrote } from "./Form";
import { LRows, LSection } from "./DetailParts";
import { acceleratorCaps, companionApi, keycaps, modsOf, needsMacModifier, problemWords, recommendedFor, recordPress, shortcutLine, statusIsFault, statusWords, trayWords } from "../shell/desktopCompanion";
import type { CompanionApi, CompanionState, HotkeyAction, Mods, Problem } from "../shell/desktopCompanion";
import "../design/desktop-companion.css";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

const ACTIONS: ReadonlyArray<{ value: HotkeyAction; name: string }> = [
  { value: "quick_capture", get name() { return t("settings.desktopCompanionSection.quickCapture"); } },
  { value: "summon", get name() { return t("settings.desktopCompanionSection.summonPill"); } },
];

/** The section, in a desktop shell with a companion alone. */
export function DesktopCompanionSection(): JSX.Element {
  const api = companionApi();
  return <Show when={api}>{(a) => <CompanionRows api={a()} />}</Show>;
}

/** Whether Settings → General draws the section here (its search finds its rows then). */
export const companionOffered = (): boolean => companionApi() !== null;

/** A refusal the shell sent as `{ code, … }`, read back; anything else is "not a shortcut". */
function problemOf(err: unknown): Problem {
  try {
    const p = JSON.parse(String(err)) as Problem;
    if (p && typeof p === "object" && typeof p.code === "string") return p;
  } catch {
    /* not the shell's JSON */
  }
  return { code: "invalid", part: "" };
}

function Keycaps(props: { caps: string[]; fault?: boolean }): JSX.Element {
  return (
    <span class={props.fault ? "dcs-caps fault" : "dcs-caps"}>
      <For each={props.caps}>{(c) => <kbd class="dcs-cap">{c}</kbd>}</For>
    </span>
  );
}

function CompanionRows(props: { api: CompanionApi }): JSX.Element {
  const [st, setSt] = createSignal<CompanionState | null>(null);
  /** Listening for keys: the modifiers held so far. */
  const [rec, setRec] = createSignal<Mods | null>(null, { ownedWrite: true });
  /** Keys tried and refused (a conflict, no modifier): shown in the fault colour, never saved. */
  const [tried, setTried] = createSignal<{ accelerator: string; problem: Problem } | null>(null);
  const keyId = uid("dcs-k");
  const platform = () => st()?.platform ?? "macos";
  const took = (s: CompanionState): Wrote => (setSt(s), true);
  const refused = (): Wrote => t("settingsInline.settings.notSaved");
  /**
   * The Menu bar refused: a tray build that failed (or panicked) leaves it off and the shell says why in its state,
   * which the row's line shows (`Tray unavailable`). Said there alone, never again as a "Not saved" toast.
   */
  const trayRefused = async (on: boolean): Promise<Wrote> => {
    const s = await props.api.getState().catch(() => null);
    if (s) setSt(s);
    return on && s && !s.tray_enabled && s.tray_reason === "failed" ? true : t("settingsInline.settings.notSaved");
  };

  let listening = false;
  /**
   * The shell has said it is recording for this listen (its answer, or a state it sent): only after that does a state
   * saying it is not recording end the listen (the shell's 30s limit), never one sent before the recording began.
   */
  let sawShellRecording = false;
  /** Bumped each time a listen starts or stops: an answer for an earlier one is never taken as this one's. */
  let turn = 0;
  const onKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = recordPress(e, platform());
    if (r.kind === "held") return void setRec(r.mods);
    if (r.kind === "ignored") return;
    stop();
    if (r.kind === "cancel") return;
    if (r.problem) return void setTried({ accelerator: r.accelerator, problem: r.problem });
    void save(r.accelerator);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (rec()) setRec(modsOf(e, platform()));
  };
  // The window or the page left while listening: the recording ends, and the shortcut comes back.
  const onBlur = () => stop();
  const onHidden = () => document.visibilityState === "hidden" && stop();
  /** Ends the listen; `tell`: the shell is told too (left out when the shell ended it itself). */
  const stop = (tell = true) => {
    if (!listening) return;
    listening = false;
    sawShellRecording = false;
    turn++;
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("visibilitychange", onHidden);
    setRec(null);
    if (tell) void props.api.setRecording(false).then(setSt, () => {});
  };
  /** A state from the shell: while listening, one saying it stopped recording (after it said it started) ends the listen. */
  const heard = (s: CompanionState) => {
    setSt(s);
    if (!listening) return;
    if (s.recording) sawShellRecording = true;
    else if (sawShellRecording) stop(false);
  };
  const start = () => {
    if (listening) return stop();
    listening = true;
    sawShellRecording = false;
    const mine = ++turn;
    setTried(null);
    setRec({ cmdOrCtrl: false, ctrl: false, alt: false, shift: false, sup: false });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onHidden);
    // The shortcut in effect is let go while keys are recorded, so they reach this page.
    void props.api.setRecording(true).then((s) => {
      if (mine === turn && listening && s.recording) sawShellRecording = true;
      setSt(s);
    }, () => {});
  };
  const save = (accelerator: string | null, enabled = st()?.hotkey_enabled ?? true) =>
    props.api.setHotkey({ enabled, accelerator }).then(
      (s) => (setTried(null), setSt(s)),
      (err) => accelerator && setTried({ accelerator, problem: problemOf(err) }),
    );

  onSettled(() => {
    void props.api.getState().then((s) => {
      setSt(s);
      // A recording an earlier page left running (a reload mid-recording): ended, so the shortcut is back.
      if (s.recording && !listening) void props.api.setRecording(false).then(setSt, () => {});
    }, () => {});
    const off = props.api.onState(heard);
    return () => {
      off();
      stop();
    };
  });
  onCleanup(stop);

  const shownCaps = () => {
    const r = rec();
    if (r) return keycaps(r, null, platform());
    const t = tried();
    if (t) return acceleratorCaps(t.accelerator, platform());
    return acceleratorCaps(st()?.hotkey_accelerator, platform());
  };
  const line = (): { words: string; fault: boolean } => {
    if (rec()) return { words: t("settings.desktopCompanionSection.pressKeysEscCancel"), fault: false };
    const one = tried();
    if (one) return { words: problemWords(one.problem), fault: true };
    const s = st()!;
    // Refused for want of ⌘ or ⌃ (macOS 15.0–15.1): said here, on the keys' own row, in the fault colour.
    if (needsMacModifier(s.hotkey)) return { words: statusWords(s), fault: true };
    // Working as set: the keys say it. Unsupported or not registered: Global shortcut's line says it. Nothing twice.
    if (s.hotkey.state === "active" || s.hotkey.state === "paused" || s.hotkey.state === "unsupported" || s.hotkey.state === "error") return { words: "", fault: false };
    return { words: statusWords(s), fault: statusIsFault(s.hotkey) };
  };

  return (
    <Show when={st()}>
      {(s) => (
        <LSection find="Menu bar & shortcut" name={t("settings.desktopCompanionSection.menuBarShortcut")} note={t("settings.settings.device")} class="dcs" data={{ "data-companion": s().platform }}>
          <LRows>
            <LSwitch find="Menu bar" name={t("settings.desktopCompanionSection.menuBar")} line={trayWords(s())} checked={s().tray_enabled} onChange={(on) => props.api.setTray(on).then(took, () => trayRefused(on))} />
            <Show when={s().tray_enabled}>
              <LSwitch find="Close to menu bar" name={t("settings.desktopCompanionSection.closeMenuBar")} line={s().close_to_tray ? t("settings.desktopCompanionSection.keepsPillRunning") : ""} checked={s().close_to_tray} onChange={(on) => props.api.setCloseToTray(on).then(took, refused)} />
            </Show>
            <LSwitch
              find="Global shortcut" name={t("settings.desktopCompanionSection.globalShortcut")}
              line={shortcutLine(s())}
              checked={s().hotkey_enabled}
              onChange={(on) => {
                setTried(null);
                // Turned on with no keys yet: the recommended ones, so it works at once.
                const keys = on && !s().hotkey_accelerator ? recommendedFor(platform()) : undefined;
                return props.api.setHotkey({ enabled: on, ...(keys ? { accelerator: keys } : {}) }).then(took, refused);
              }}
            />
            <Show when={s().hotkey_enabled}>
              <li class="dcs-key">
                <div class="us-row dcs-row" data-recording={rec() ? "" : undefined} data-fault={line().fault ? "" : undefined}>
                  <LWords name={t("settings.desktopCompanionSection.shortcutKey")} nameId={keyId} line={line().words} lineFault={line().fault} />
                  <span class="us-row-e dcs-end">
                    <button type="button" class="dcs-rec" aria-labelledby={keyId} aria-pressed={rec() ? "true" : "false"} onClick={start}>
                      <Show when={shownCaps().length} fallback={<span class="dcs-rec-none">{rec() ? t("settings.desktopCompanionSection.pressKeys") : t("settingsInline.form.notSet")}</span>}>
                        <Keycaps caps={shownCaps()} fault={!!tried()} />
                        <Show when={rec()}>
                          <span class="dcs-rec-none">{t("settings.desktopCompanionSection.pressKeys")}</span>
                        </Show>
                      </Show>
                    </button>
                    <Show when={!rec() && (s().hotkey_accelerator || tried())}>
                      <button type="button" class="u-ib dcs-clear" aria-label={t("settings.desktopCompanionSection.clearShortcut")} title={t("settings.desktopCompanionSection.clearShortcut")} onClick={() => (setTried(null), void save(null))}>
                        <Ic i="i-x" class="u-ic" />
                      </button>
                    </Show>
                    <Show when={!rec() && (s().hotkey_accelerator !== recommendedFor(platform()) || tried())}>
                      <span class="dcs-acts">
                        <button type="button" class="u-btn quiet dcs-act" onClick={() => void save(recommendedFor(platform()), true)}>
                          {t("settingsInline.settings.reset")}
                        </button>
                      </span>
                    </Show>
                  </span>
                </div>
              </li>
              <LChoice find="Shortcut action" name={t("settings.desktopCompanionSection.shortcutAction")} value={s().hotkey_action} options={ACTIONS} onChange={(v) => props.api.setHotkey({ enabled: s().hotkey_enabled, action: v as HotkeyAction }).then(took, refused)} />
            </Show>
          </LRows>
        </LSection>
      )}
    </Show>
  );
}
