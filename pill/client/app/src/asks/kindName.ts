// A vault item's kind in a word, in the app's language: `KIND_NAMES` of the vault, for what an ask draws.

import type { SecretKind } from "@pill/sync/vault";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

const NAME: Readonly<Record<SecretKind, () => string>> = {
  generic: () => t("asks.kind.secret"),
  api_key: () => t("asks.kind.apiKey"),
  password: () => t("asks.find.password"),
  totp: () => t("asks.kind.totp"),
  card: () => t("asks.find.card"),
  custom: () => t("asks.kind.custom"),
};

/** Whether a word is a kind this app knows, never one an object is born with. */
export const isSecretKind = (word: string): word is SecretKind => Object.hasOwn(NAME, word);
export const kindName = (kind: SecretKind): string => NAME[kind]();
