// Where the vault's list stands (VS-3R): what is typed, the tab, the source picked. Kept outside the page, so opening
// an entry and coming back finds the list as it was left, and another page (a source's "Items") can open it on its own.

import { createSignal } from "solid-js";
import type { VaultFilter, VaultTab } from "@pill/sync";

export type TabId = VaultTab | "sources";

export const [vaultQuery, setVaultQuery] = createSignal("", { ownedWrite: true });
export const [vaultTab, setVaultTab] = createSignal<TabId>("all", { ownedWrite: true });
export const [vaultFilter, setVaultFilter] = createSignal<VaultFilter>("all", { ownedWrite: true });

/** The list opened on its Sources (Settings' search, "Password managers"). */
export function showSources(): void {
  setVaultQuery("");
  setVaultTab("sources");
}
/** The list opened on one source's entries (a source's page, "Items"). */
export function showSourceItems(id: string): void {
  setVaultQuery("");
  setVaultTab("all");
  setVaultFilter(`source:${id}`);
}
