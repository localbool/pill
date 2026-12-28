// The legal, support and community links on pill.dev a person may want before and after signing in: the privacy policy,
// the terms, support, and Discord (pill.dev/discord sends on to it). Linked from the sign-in page's foot and from
// Settings, General (About), whose search lists them too (settings/findSettings.ts); each opens outside the app.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/panels";

/** One link: its name in Settings, its short name on the sign-in page, and its address on pill.dev. */
export interface LegalLink {
  readonly name: string;
  readonly short: string;
  readonly href: string;
}

export const LEGAL_LINKS: readonly LegalLink[] = [
  {
    get name() {
      return t("panels.legal.privacy");
    },
    get short() {
      return t("panels.legal.privacyShort");
    },
    href: "https://pill.dev/privacy/",
  },
  {
    get name() {
      return t("panels.legal.terms");
    },
    get short() {
      return t("panels.legal.termsShort");
    },
    href: "https://pill.dev/terms/",
  },
  {
    get name() {
      return t("panels.legal.support");
    },
    get short() {
      return t("panels.legal.support");
    },
    href: "https://pill.dev/support/",
  },
  { name: "Discord", short: "Discord", href: "https://pill.dev/discord" },
];
