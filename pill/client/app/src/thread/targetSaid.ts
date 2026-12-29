// The hub's own words for where a run goes, as they are drawn: a group of targets by its name, a target by what is
// a name in it and what is not. Shared by the composer's picker, Settings' and a role's, so each says them alike.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";
import type { Key } from "../i18n/types";
import { LOST_TARGET } from "./lostTarget";

/** What the hub's groups of targets are called, by its own name for each. */
const GROUP_SAYS = { "Sandbox providers": "composer.place.sandboxes", "Isolated VMs on machines": "composer.place.vms", "Machines (direct)": "composer.place.machines" } as const satisfies Record<string, Key>;
export const groupSaid = (name: string): string => (Object.hasOwn(GROUP_SAYS, name) ? t(GROUP_SAYS[name as keyof typeof GROUP_SAYS]) : name);
/** What the hub adds to a machine's name for its Isolated VM. */
const VM_SUFFIX = ", Isolated VM";
/** A target's words as they are drawn: the names in them as they are, the rest in the app's language. */
export const targetSaid = (words: string): string =>
  words === LOST_TARGET ? t("composer.place.lost") : words.endsWith(VM_SUFFIX) ? t("composer.place.vmOf", { name: words.slice(0, -VM_SUFFIX.length) }) : words;
