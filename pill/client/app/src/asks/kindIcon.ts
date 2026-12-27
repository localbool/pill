// The mark of each kind of typed secret. Alone here: a draft's chip draws one from the first screen, and needs nothing
// else of the vault.

import type { SecretKind } from "@pill/sync/vault";

/** The kinds' marks. */
export const KIND_ICON: Readonly<Record<SecretKind, string>> = { card: "i-card", password: "i-key", totp: "i-clock", api_key: "i-code", generic: "i-lock", custom: "i-layers" };
