// Every licence text and notice the app carries, as Open Source Licenses lists them: the list is `public/licenses/`
// itself, read as the app is built (`tools/license-index.mjs`). What is said here only names a file better than its own
// name does; one not named here is listed all the same. No page here, so the unit tests read it.

import type { LicenseFile } from "../../../tools/license-index.mjs";
import { wordsFound } from "../find";

declare const __PILL_LICENSES__: readonly LicenseFile[];

/** The sections of the list: the fonts by where the app uses them, as three families come twice, for Office and for PDF,
 * their texts not the same to the letter. `fonts`: one this file does not place. */
export type LicenseGroup = "notices" | "app" | "office" | "pdf" | "fonts" | "texts";

export interface LicenseText {
  /** Its page's address: `#/settings/general/licenses/<id>`, from its file's name. */
  id: string;
  /** Its name in `licenses/`. */
  file: string;
  name: string;
  group: LicenseGroup;
  /** The licence the text is, over it on its page; left out where the name says it. */
  license?: string;
  /** That licence's SPDX name, which the filter finds it by. */
  spdx?: string;
}

const OFL = { license: "SIL Open Font License 1.1", spdx: "OFL-1.1" };
const BSD = { license: "BSD 3-Clause License", spdx: "BSD-3-Clause" };
const APP = { group: "app" } as const;
const OFFICE = { group: "office" } as const;
const PDF = { group: "pdf" } as const;

/** What a file's own name does not say. */
const KNOWN: Readonly<Record<string, Partial<Pick<LicenseText, "name" | "group" | "license" | "spdx">>>> = {
  "NOTICE.txt": { name: "Pill notice" },
  "THIRD_PARTY_NOTICES.md": { name: "Third-party notices" },
  "OFL-AtkinsonHyperlegibleNext.txt": APP,
  "OFL-FiraCode.txt": APP,
  "OFL-IBMPlexMono.txt": APP,
  "OFL-InstrumentSans.txt": APP,
  "OFL-Inter.txt": APP,
  "OFL-JetBrainsMono.txt": { ...APP, name: "JetBrains Mono" },
  "OFL-Newsreader.txt": APP,
  "OFL-ArimoCF.txt": OFFICE,
  "OFL-Caladea.txt": OFFICE,
  "OFL-Carlito.txt": OFFICE,
  "OFL-CelebornCF.txt": OFFICE,
  "OFL-IntosCF.txt": OFFICE,
  "OFL-IntosDisplayCF.txt": OFFICE,
  "OFL-Liberation.txt": OFFICE,
  "OFL-TinosCF.txt": OFFICE,
  "LICENSE-Caladea.txt": PDF,
  "LICENSE-Carlito.txt": PDF,
  "LICENSE-Liberation.txt": PDF,
  "LICENSE-Vazirmatn.txt": PDF,
  "LICENSE-Apache-2.0.txt": { name: "Apache License 2.0", spdx: "Apache-2.0" },
  "LICENSE-GPL-3.0.txt": { name: "GNU General Public License 3.0", spdx: "GPL-3.0" },
  "LICENSE-LGPL-3.0.txt": { name: "GNU Lesser General Public License 3.0", spdx: "LGPL-3.0" },
  "EPL-2.0.txt": { name: "Eclipse Public License 2.0", spdx: "EPL-2.0" },
  "LICENSE-Unicode-3.0.txt": { name: "Unicode License 3.0", spdx: "Unicode-3.0" },
  "LICENSE-cmaps.txt": { name: "PDF character maps", ...BSD },
  "LICENSE-standard-fonts.txt": { name: "PDF standard fonts", ...BSD },
};

/** A file's name as words: `OFL-IBMPlexMono.txt` is "IBM Plex Mono", `LICENSE-MPL-2.0.txt` "MPL-2.0". */
function nameOf(file: string): string {
  const stem = file.replace(/\.(?:txt|md)$/, "").replace(/^(?:OFL|LICENSE)-/, "");
  return stem.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
}

const groupOf = ({ file, ofl }: LicenseFile): LicenseGroup => (ofl ? "fonts" : /NOTICE/.test(file) ? "notices" : "texts");

/** The files as the list has them, each section by name; Pill's own notice first. */
export function licenseTexts(files: readonly LicenseFile[]): LicenseText[] {
  return files
    .map((f) => ({ id: f.file.replace(/\.(?:txt|md)$/, "").toLowerCase(), file: f.file, name: nameOf(f.file), group: groupOf(f), ...(f.ofl ? OFL : {}), ...(Object.hasOwn(KNOWN, f.file) ? KNOWN[f.file] : {}) }))
    .sort((a, b) => Number(b.file === "NOTICE.txt") - Number(a.file === "NOTICE.txt") || a.name.localeCompare(b.name, "en"));
}

export const LICENSE_TEXTS: readonly LicenseText[] = licenseTexts(typeof __PILL_LICENSES__ === "undefined" ? [] : __PILL_LICENSES__);

export const licenseText = (id: string | undefined): LicenseText | undefined => LICENSE_TEXTS.find((t) => t.id === id);

/** The title of a page under `general/licenses`: the list's own name, a text's, or "Not found". */
export function licensesTitle(path: readonly string[]): string {
  if (!path.length) return "Open Source Licenses";
  return (path.length === 1 && licenseText(path[0])?.name) || "Not found";
}

/** The sections in their order; `spdx`: the licence every text in it is, said once beside its name. */
const SECTIONS: ReadonlyArray<{ group: LicenseGroup; name: string; spdx?: string }> = [
  { group: "notices", name: "Notices" },
  { group: "app", name: "App fonts", spdx: OFL.spdx },
  { group: "office", name: "Office fonts", spdx: OFL.spdx },
  { group: "pdf", name: "PDF fonts", spdx: OFL.spdx },
  { group: "fonts", name: "Other fonts", spdx: OFL.spdx },
  { group: "texts", name: "Other licenses" },
];

export const sectionName = (group: LicenseGroup): string => SECTIONS.find((s) => s.group === group)!.name;

/** What a text's row ends with: its licence, where neither the section nor the name says it. */
export const rowValue = (t: LicenseText): string | undefined => (t.group === "texts" && t.license ? t.spdx : undefined);

/** The sections with what a filter finds in them, by name, licence or use; one with nothing found is left out. */
export function licenseSections(typed: string): Array<{ group: LicenseGroup; name: string; spdx?: string; texts: LicenseText[] }> {
  const q = typed.trim();
  const found = (t: LicenseText) => !q || wordsFound(`${t.name} ${t.license ?? ""} ${t.spdx ?? ""} ${sectionName(t.group)}`, q);
  return SECTIONS.map((s) => ({ ...s, texts: LICENSE_TEXTS.filter((t) => t.group === s.group && found(t)) })).filter((s) => s.texts.length > 0);
}
