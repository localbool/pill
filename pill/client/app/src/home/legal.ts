// The legal, support and community links on pill.dev a person may want before and after signing in: the privacy policy,
// the terms, support, and Discord (pill.dev/discord sends on to it). Linked from the sign-in page's foot and from
// Settings, General (About), whose search lists them too (settings/findSettings.ts); each opens outside the app.

/** One link: its name in Settings, its short name on the sign-in page, and its address on pill.dev. */
export interface LegalLink {
  readonly name: string;
  readonly short: string;
  readonly href: string;
}

export const LEGAL_LINKS: readonly LegalLink[] = [
  { name: "Privacy Policy", short: "Privacy", href: "https://pill.dev/privacy/" },
  { name: "Terms of Service", short: "Terms", href: "https://pill.dev/terms/" },
  { name: "Support", short: "Support", href: "https://pill.dev/support/" },
  { name: "Discord", short: "Discord", href: "https://pill.dev/discord" },
];
