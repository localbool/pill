// The typefaces the Appearance choices offer, by name, each with the stack it is drawn in: the picker writes every
// choice in its own face. The stacks are `appearance.css`'s, held to it by `test/appearance-settings.test.mjs`; each ends
// in a tail said there once, which is the page's language's.

import type { SupportedLocale } from "../i18n/types";
import type { CodeFont, ReadingFont, UiFont } from "./types";
import "../i18n/catalogs/en/appearance";
import { t } from "../i18n/t";

export interface Face<V extends string> {
  value: V;
  name: string;
  /** A `font-family`; the interface's own for `same`. */
  stack: string;
}

const INSTRUMENT = '"Instrument Sans", var(--u-tail)';
const SYSTEM = "var(--u-system)";
const INTER = '"Pill Inter", var(--u-tail)';
const ATKINSON = '"Pill Atkinson Hyperlegible Next", var(--u-tail)';

export const UI_FACES: ReadonlyArray<Face<UiFont>> = [
  { value: "instrument_sans", name: "Instrument Sans", stack: INSTRUMENT },
  { value: "system", get name() { return t("appearance.faces.system"); }, stack: SYSTEM },
  { value: "inter", name: "Inter", stack: INTER },
  { value: "atkinson", name: "Atkinson Hyperlegible Next", stack: ATKINSON },
];
export const READING_FACES: ReadonlyArray<Face<ReadingFont>> = [
  { value: "same", get name() { return t("appearance.faces.sameInterface"); }, stack: "var(--u-sans)" },
  ...UI_FACES,
  { value: "newsreader", name: "Newsreader", stack: '"Pill Newsreader", var(--u-tail-serif)' },
];
export const CODE_FACES: ReadonlyArray<Face<CodeFont>> = [
  { value: "jetbrains_mono", name: "JetBrains Mono", stack: '"JetBrains Mono", var(--u-tail-mono)' },
  { value: "system_mono", name: "System Mono", stack: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, "Roboto Mono", var(--u-tail-mono)' },
  { value: "ibm_plex_mono", name: "IBM Plex Mono", stack: '"Pill IBM Plex Mono", var(--u-tail-mono)' },
  { value: "fira_code", name: "Fira Code", stack: '"Pill Fira Code", var(--u-tail-mono)' },
];

/**
 * What a choice is shown with, under its name: in Chinese the opening of the Thousand Character Classic, the Latin kept
 * beside it, as that is what each choice changes. Code is Latin in every language.
 */
export const SPECIMEN = {
  en: { ui: "Aa Bb 0123", read: "Sphinx of black quartz, judge my vow.", code: "{ } => 0O 1lI" },
  "zh-CN": { ui: "天地玄黄 Aa Bb 0123", read: "天地玄黄，宇宙洪荒。Sphinx 0123", code: "{ } => 0O 1lI" },
  "zh-TW": { ui: "天地玄黃 Aa Bb 0123", read: "天地玄黃，宇宙洪荒。Sphinx 0123", code: "{ } => 0O 1lI" },
} as const satisfies Record<SupportedLocale, { ui: string; read: string; code: string }>;

/** Asks for the files of a list's faces, so each is drawn in its own as soon as it is in. Never rejects. */
export function loadFaces(faces: ReadonlyArray<Face<string>>, set: Pick<FontFaceSet, "load"> | undefined = globalThis.document?.fonts): void {
  for (const f of faces) {
    const own = /^"[^"]+"/.exec(f.stack)?.[0];
    if (own) void set?.load(`15px ${own}`).catch(() => {});
  }
}
