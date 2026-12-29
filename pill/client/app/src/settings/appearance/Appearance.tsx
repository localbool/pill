// Settings' Appearance (wiki design/appearance-and-theming/ui-and-palettes/screens): the app in small over the choices
// that change it, `#/settings/appearance`; under it the theme builder. Each section says once whether its choices are the
// member's on every device or this device's; a row that differs from its section says so itself.
//
// Drawn only where the choices have a page (`appearanceListed`): on a hub that does not keep them, its address is
// General's. While a hub that does is still out of reach, what is synced is shown and waits, and this device's is changed.

import { Show, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { CODE_STEPS, READING_STEPS, TEXT_STEPS } from "../../appearance/device";
import { CODE_FACES, READING_FACES, SPECIMEN, UI_FACES } from "../../appearance/faces";
import { activeLocale } from "../../i18n/store";
import { PALETTES, paletteFor, paletteOfCustom } from "../../appearance/palettes";
import type { ThemeDraft } from "../../appearance/importExport";
import { THEMES_MOST } from "../../appearance/prefs";
import { appearanceListed, appearanceOffered, changeDevice, device, synced } from "../../appearance/store";
import type { Density, MotionChoice, Palette, ReadingWidth } from "../../appearance/types";
import { phone } from "../../kit/frame";
import { Btn } from "../../kit/Button";
import { Empty, Skeleton } from "../../kit/States";
import { getPlatform } from "../../platform";
import { isApplePlatform } from "../../shell/newShortcut";
import { mode, setTheme, shownTheme, theme } from "../../theme";
import type { Theme } from "../../theme";
import { LActs, LPage, LRow, LRows, LSection } from "../DetailParts";
import { LChoice, LSwitch } from "../Form";
import type { AreaDef, GoTo } from "../Settings";
import { Builder, BuilderTools, DraftChip, builderTitle, fromTop, keyOf, themeAt } from "./Builder";
import { Preview } from "./Preview";
import { ExportSheet, ImportSheet } from "./ThemeFiles";
import { choose, deleteTheme, deviceIsDefault, duplicateTheme, matchCode, readTerminal, resetAll, resetDevice, resetSynced, syncedIsDefault, syncedLive, terminalSize, themesFull, themesNow } from "./acts";
import { AccentRow, FacePicker, PaletteGrid, SizeStep } from "./parts";
import type { Tile } from "./parts";
import "../../design/appearance-settings.css";
import { notFound } from "../shared";
import "../../i18n/catalogs/en/appearance";
import "../../i18n/catalogs/en/fleet";
import { t, tIn } from "../../i18n/t";
import { modeChoices, modeWords } from "../../appearance/modeWords";

const DENSITIES: Array<{ value: Density; name: string }> = [
  { value: "compact", get name() { return t("appearance.appearance.compact"); } },
  { value: "default", get name() { return t("appearance.appearance.default"); } },
  { value: "comfortable", get name() { return t("appearance.appearance.comfortable"); } },
];
const WIDTHS: Array<{ value: ReadingWidth; name: string }> = [
  { value: "narrow", get name() { return t("appearance.appearance.narrow"); } },
  { value: "default", get name() { return t("appearance.appearance.default"); } },
  { value: "wide", get name() { return t("appearance.appearance.wide"); } },
  { value: "full", get name() { return t("appearance.appearance.full"); } },
];
const MOTIONS: Array<{ value: MotionChoice; name: string }> = [
  { value: "system", get name() { return t("appearance.faces.system"); } },
  { value: "full", get name() { return t("appearance.appearance.full2"); } },
  { value: "reduced", get name() { return t("appearance.appearance.reduced"); } },
];
/** A size of its own, or the text's: "" is the latter. */
const sizes = (steps: readonly number[]) => [{ value: "", name: t("appearance.appearance.sameTextSize") }, ...steps.map((n) => ({ value: String(n), name: `${n}%` }))];
const sizeOf = (v: string): number | null => (v ? Number(v) : null);

/** Whether Cmd or Ctrl with + and − steps the text here: a browser tab keeps those keys for its own zoom (`main.tsx`). */
const keysHere = (): boolean => getPlatform().kind === "desktop" || window.matchMedia("(display-mode: standalone)").matches;

function AppearancePage(props: { go: GoTo }): JSX.Element {
  const p = synced;
  const d = device;
  const palette = createMemo(() => paletteFor(p()));
  const accent = () => p().accent ?? null;
  const shade = () => (mode() === "ink" ? ("dark" as const) : ("light" as const));
  // What the pointer rests on, in the preview alone: a palette, or an accent (null is Default, undefined none).
  const [tryPalette, setTryPalette] = createSignal<Palette | null>(null);
  const [tryAccent, setTryAccent] = createSignal<string | null | undefined>(undefined);
  const [importing, setImporting] = createSignal(false);
  const [out, setOut] = createSignal<ThemeDraft | null>(null);
  readTerminal();
  let pin: HTMLDivElement | undefined;
  // (Back from the builder, the control that opened it takes the keyboard after this, and is brought into view.)
  onSettled(() => {
    fromTop(pin!);
  });
  const tiles = createMemo((): Tile[] => [...PALETTES.map((x) => ({ palette: x })), ...(p().custom_themes ?? []).map((t) => ({ palette: paletteOfCustom(t), own: t.id }))]);
  const pick = (id: string) => (setTryPalette(null), void choose({ theme: id === "pill" ? null : id }));
  const more = (id: string, act: string) => {
    if (act === "edit") props.go("appearance", ["custom", id]);
    else if (act === "duplicate") duplicateTheme(id);
    else if (act === "export") setOut(themesNow().find((t) => t.id === id) ?? null);
    else if (act === "delete") deleteTheme(id);
  };
  const apple = isApplePlatform();
  const keys = keysHere() ? { less: apple ? "⌘−" : "Ctrl+−", more: apple ? "⌘+" : "Ctrl++" } : undefined;
  return (
    <LPage class="ap-page">
      <div class="ap-pin" ref={(el) => (pin = el)}>
        <Preview palette={tryPalette() ?? palette()} accent={tryAccent() === undefined ? accent() : tryAccent()} shade={shade()} wrap={p().code_wrap === true} />
      </div>
      <LSection find="Theme" name={t("appearance.appearance.theme")} note={t("appearance.appearance.synced")}>
        <LRows>
          <LChoice seg find="Mode" name={t("appearance.appearance.mode")} line={t("appearance.appearance.device")} value={shownTheme()} options={modeChoices()} onChange={(v) => (setTheme(v as Theme), true)} />
          <li class="ap-pal">
            <PaletteGrid tiles={tiles()} value={palette().id} onPick={pick} onTry={setTryPalette} onMore={more} full={themesFull()} disabled={!syncedLive()} />
            <div class="ap-new">
              <Btn disabled={themesFull() || !syncedLive()} onClick={() => props.go("appearance", ["builder"])}>
                {t("appearance.appearance.newTheme")}
              </Btn>
              <Btn disabled={themesFull() || !syncedLive()} onClick={() => setImporting(true)}>
                {t("appearance.appearance.import")}
              </Btn>
              <Show when={themesFull()}>
                <span class="ap-full">{t("appearance.appearance.themesFull", { n: String(THEMES_MOST), most: String(THEMES_MOST) })}</span>
              </Show>
            </div>
          </li>
          <AccentRow value={accent()} palette={palette()} shade={shade()} onPick={(a) => void choose({ accent: a })} onTry={setTryAccent} disabled={!syncedLive()} />
        </LRows>
      </LSection>
      <LSection find="Fonts" name={t("appearance.appearance.fonts")} note={t("appearance.appearance.synced")}>
        <LRows>
          <FacePicker name={t("appearance.appearance.interface")} value={p().ui_font ?? "instrument_sans"} faces={UI_FACES} specimen={SPECIMEN[activeLocale()].ui} disabled={!syncedLive()} onPick={(v) => void choose({ ui_font: v })} />
          <FacePicker name={t("appearance.appearance.reading")} value={p().reading_font ?? "same"} faces={READING_FACES} specimen={SPECIMEN[activeLocale()].read} disabled={!syncedLive()} onPick={(v) => void choose({ reading_font: v })} />
          <FacePicker name={t("appearance.appearance.code")} value={p().code_font ?? "jetbrains_mono"} faces={CODE_FACES} specimen={SPECIMEN[activeLocale()].code} disabled={!syncedLive()} onPick={(v) => void choose({ code_font: v })} />
        </LRows>
      </LSection>
      <LSection find="Size and layout" name={t("appearance.appearance.sizeLayout")} note={t("appearance.appearance.device")}>
        <LRows>
          <SizeStep name={t("appearance.appearance.textSize")} value={d().fontScale} steps={TEXT_STEPS} keys={keys} onPick={(fontScale) => changeDevice({ fontScale })} />
          <LChoice find="Reading size" name={t("appearance.appearance.readingSize")} value={String(d().readingScale ?? "")} options={sizes(READING_STEPS)} onChange={(v) => (changeDevice({ readingScale: sizeOf(v) }), true)} />
          <LChoice seg find="Density" name={t("appearance.appearance.density")} value={d().density} options={DENSITIES} onChange={(v) => (changeDevice({ density: v as Density }), true)} />
          <Show when={!phone()}>
            <LChoice seg find="Reading width" name={t("appearance.appearance.readingWidth")} value={d().readingWidth} options={WIDTHS} onChange={(v) => (changeDevice({ readingWidth: v as ReadingWidth }), true)} />
          </Show>
        </LRows>
      </LSection>
      <LSection find="Code and Terminal" name={t("appearance.appearance.codeTerminal")} note={t("appearance.appearance.synced")}>
        <LRows>
          <LChoice find="Code size" name={t("appearance.appearance.codeSize")} line={t("appearance.appearance.device")} value={String(d().codeScale ?? "")} options={sizes(CODE_STEPS)} onChange={(v) => (changeDevice({ codeScale: sizeOf(v) }), true)} />
          <Show when={terminalSize()}>
            {(pct) => (
              <LRow
                find="Terminal size" name={t("appearance.appearance.terminalSize")}
                line={t("appearance.appearance.device")}
                value={`${pct()}%`}
                end={<Btn onClick={matchCode}>{t("appearance.appearance.matchCode")}</Btn>}
              />
            )}
          </Show>
          <LSwitch find="Wrap long lines" name={t("appearance.appearance.wrapLongLines")} disabled={!syncedLive()} checked={p().code_wrap === true} onChange={(on) => (void choose({ code_wrap: on ? true : null }), true)} />
          <LSwitch find="Match Terminal to theme" name={t("appearance.appearance.matchTerminalTheme")} disabled={!syncedLive()} checked={p().terminal_sync !== false} onChange={(on) => (void choose({ terminal_sync: on ? null : false }), true)} />
        </LRows>
      </LSection>
      <LSection find="Motion" name={t("appearance.appearance.motion")} note={t("appearance.appearance.device")}>
        <LRows>
          <LChoice seg find="Motion" name={t("appearance.appearance.motion")} value={d().motion} options={MOTIONS} onChange={(v) => (changeDevice({ motion: v as MotionChoice }), true)} />
        </LRows>
      </LSection>
      <LSection find="Reset" name={t("appearance.appearance.reset")}>
        <LActs>
          <Btn disabled={deviceIsDefault(d(), theme(), terminalSize())} onClick={resetDevice}>
            {t("appearance.appearance.resetDevice")}
          </Btn>
          <Btn disabled={!syncedLive() || syncedIsDefault(p())} onClick={resetSynced}>
            {t("appearance.appearance.resetSynced")}
          </Btn>
        </LActs>
      </LSection>
      <ImportSheet open={importing()} onClose={() => setImporting(false)} onAdded={() => setTryPalette(null)} />
      <ExportSheet theme={out()} onClose={() => setOut(null)} />
    </LPage>
  );
}

/** An address that names no theme: the bar says "Not found", and this is the way back. */
const NoTheme = (props: { go: GoTo }): JSX.Element => (
  <Empty title={t("appearance.appearance.noSuchTheme")} icon="i-search" actions={<Btn onClick={() => props.go("appearance", [])}>{t("appearance.appearance.openAppearance")}</Btn>} />
);

function AppearanceArea(props: { path: string[]; go: GoTo }): JSX.Element {
  // A hub that keeps no such choices: General has the mode, so an old link lands there. Before one not known here has
  // said, the page waits.
  createEffect(
    () => appearanceOffered() === false,
    (none) => {
      if (none) props.go("general", [], { replace: true });
    },
  );
  const key = createMemo(() => keyOf(props.path));
  return (
    <Show
      when={appearanceListed()}
      fallback={
        <LPage>
          <div aria-busy="true">
            <Skeleton lines={8} />
          </div>
        </LPage>
      }
    >
      <Show when={props.path.length} fallback={<AppearancePage go={props.go} />}>
        <Show when={key()} keyed fallback={<NoTheme go={props.go} />}>
          {(of) => (
            <Show when={themeAt(of)} fallback={<NoTheme go={props.go} />}>
              <Builder of={of} />
            </Show>
          )}
        </Show>
      </Show>
    </Show>
  );
}

function title(path: string[]): string {
  if (!path.length || !appearanceListed()) return t("appearance.appearance.appearance");
  const key = keyOf(path);
  return key ? builderTitle(key) : notFound();
}

/** The app's own names among the themes' and their modes'. */
const NAMED = ["fleet.palettes.pillDefault", "fleet.palettes.trueBlack", "fleet.palettes.highContrast", "fleet.palettes.dark", "fleet.palettes.light"] as const;
/** What a theme is found by beside its name: its modes' names, and in another language the English of each it is shown by. */
function paletteFinds(x: Palette): string {
  const shown = [x.name, x.variants.dark, x.variants.light];
  const english = activeLocale() === "en" ? [] : NAMED.filter((k) => shown.includes(t(k))).map((k) => tIn("en", k));
  return [x.variants.dark, x.variants.light, ...english].join(" ");
}

const FINDS: ReadonlyArray<readonly [name: string, words: string]> = [
  ["Mode", "appearance theme dark light system mode night day"],
  ["New theme", "custom theme builder create colors palette"],
  ["Import", "import theme vs code vscode json file"],
  ["Accent", "accent color highlight button"],
  ["Interface", "font typeface interface inter system atkinson"],
  ["Reading", "font typeface reading serif newsreader messages"],
  ["Code", "font typeface code mono monospace jetbrains fira plex"],
  ["Text size", "text size font scale zoom larger smaller"],
  ["Reading size", "reading size font scale messages"],
  ["Density", "density compact comfortable spacing"],
  ["Reading width", "reading width column narrow wide full"],
  ["Code size", "code size font scale terminal"],
  ["Wrap long lines", "wrap long lines code"],
  ["Match Terminal to theme", "terminal theme colors sync"],
  ["Motion", "motion animation reduced reduce"],
];

function index(): Array<{ name: string; words: string; path: string[]; run?: () => void }> {
  return [
    ...FINDS.filter(([name]) => name !== "Reading width" || !phone()).map(([name, words]) => ({ name, words, path: [] })),
    ...PALETTES.map((x) => ({ name: x.name, words: `theme palette ${paletteFinds(x)}`, path: [] })),
    ...(synced().custom_themes ?? []).map((t) => ({ name: t.name, words: "theme palette custom", path: ["custom", t.id] })),
    { name: "Reset appearance", words: "reset defaults theme font size", path: [], run: resetAll },
  ];
}

/** What the list of areas says of it on the phone: `Dark · Nord`. */
const says = (): string => `${modeWords(shownTheme())} · ${paletteFor(synced()).name}`;

export const appearanceArea: AreaDef = {
  Area: AppearanceArea,
  title,
  index,
  says,
  up: () => [],
  wide: (path) => path.length > 0,
  offered: appearanceListed,
  // Its own page says so (`NoTheme`); a theme may be called "Not found".
  found: () => true,
  titleEnd: (path) => {
    const key = keyOf(path);
    return key ? <DraftChip of={key} /> : undefined;
  },
  tools: (path, go) => {
    const key = keyOf(path);
    return key && appearanceListed() ? (
      <BuilderTools of={key} leave={() => go("appearance", [])} open={(k) => go("appearance", k === key && path[0] === "builder" ? ["builder"] : path)} />
    ) : undefined;
  },
};
