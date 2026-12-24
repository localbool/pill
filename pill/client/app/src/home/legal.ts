// pill.dev's own pages a person may want before and after signing in: the privacy policy, the terms and support. Linked
// from the sign-in page's foot and from Settings, General (About); each opens outside the app.

/** One page of pill.dev's: its name in Settings, its short name on the sign-in page, and where it is. */
export interface LegalLink {
  readonly name: string;
  readonly short: string;
  readonly href: string;
}

export const LEGAL_LINKS: readonly LegalLink[] = [
  { name: "Privacy Policy", short: "Privacy", href: "https://pill.dev/privacy/" },
  { name: "Terms of Service", short: "Terms", href: "https://pill.dev/terms/" },
  { name: "Support", short: "Support", href: "https://pill.dev/support/" },
];
