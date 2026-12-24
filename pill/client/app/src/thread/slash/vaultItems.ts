// What the composer's `/vault` picker offers of what the vault holds.

import type { VaultEntry } from "@pill/sync";

/**
 * The entries a message may name. One gone from the password manager it was synced from is left out: the hub tells no
 * thread of it (`secrets.list`), so an agent could never ask for it.
 */
export const attachable = (entries: readonly VaultEntry[] | null): VaultEntry[] => (entries ?? []).filter((e) => e.upstream_deleted !== true);
