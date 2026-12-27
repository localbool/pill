// Where the vault's list stands (VS-3R, VUX-1): what is typed, the tab, the source picked, whether it is what is always
// allowed alone, and how it is grouped and sorted. Kept outside the page, so opening an entry and coming back finds the
// list as it was left, and another page (a source's "Items") can open it on its own.

import { createSignal } from "solid-js";
import type { VaultFilter, VaultTab } from "@pill/sync";

export type TabId = VaultTab | "sources";

export const [vaultQuery, setVaultQuery] = createSignal("", { ownedWrite: true });
export const [vaultTab, setVaultTab] = createSignal<TabId>("all", { ownedWrite: true });
export type GroupBy = "kind" | "source" | "access" | "none";
export type SortBy = "name" | "account" | "access" | "source";

export const [vaultFilter, setVaultFilter] = createSignal<VaultFilter>("all", { ownedWrite: true });
/** Only what someone is always allowed to use. */
export const [vaultAlways, setVaultAlways] = createSignal(false, { ownedWrite: true });
export const [vaultGroup, setVaultGroup] = createSignal<GroupBy>("kind", { ownedWrite: true });
export const [vaultSort, setVaultSort] = createSignal<{ by: SortBy; down: boolean }>({ by: "name", down: false }, { ownedWrite: true });

/** The list opened on its Sources (Settings' search, "Password managers"). */
export function showSources(): void {
  setVaultQuery("");
  setVaultTab("sources");
}
/** The list opened on one source's entries (a source's page, "Items"). */
export function showSourceItems(id: string): void {
  setVaultQuery("");
  setVaultTab("all");
  setVaultAlways(false);
  setVaultFilter(`source:${id}`);
}
