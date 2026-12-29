// Names and facts put side by side, as the member's language joins them: "Atlas and Northwind", "Atlas和 Northwind"; and
// a count of things a list only names by their plural ("3 machines").

import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { nameComma } from "./commas";

/** Names in a sentence: "A", "A and B", "A, B and C". */
export const andNames = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : t("settingsInline.listWords.and", { names: names.slice(0, -1).join(nameComma()), last: names.at(-1)! });

const MANY = {
  browsers: "settingsInline.listWords.browsers",
  channels: "settingsInline.listWords.channels",
  compartments: "settingsInline.listWords.compartments",
  integrations: "settingsInline.listWords.integrations",
  machines: "settingsInline.listWords.machines",
  profiles: "settingsInline.listWords.profiles",
  projects: "settingsInline.listWords.projects",
  threads: "settingsInline.listWords.threads",
} as const;

/** "3 machines": how many, of what a list calls its own by its English plural. */
export const manyOf = (n: number, many: string): string => (Object.hasOwn(MANY, many) ? t(MANY[many as keyof typeof MANY], { n }) : `${n} ${many}`);
