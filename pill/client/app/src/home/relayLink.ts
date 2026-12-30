// A pill.link pairing link after its redirect: the relay answers `/pair/<hub>` with a 303 to this app at
// `?relay=<origin>&hub=<id>#k=…&t=…`. Pure, so it is tested with no page.

/**
 * A pill.link relay link's key: the hub's Ed25519 key (43 characters of base64url), which only a relay link carries.
 * A direct link's is the hub's `hpk_…` key.
 */
export const relayKey = (k: string) => !k.startsWith("hpk_") && /^[A-Za-z0-9_-]{43}$/.test(k);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * The relay link a redirected address stands for (`<relay>/pair/<hub>#k=…&t=…`), or null when the address names no
 * relay and hub, names a relay that is not https (plain http only for a relay on this machine), or carries a direct
 * `hpk_` key rather than a relay key.
 */
export function redirectedLink(search: string, hash: string): string | null {
  const f = new URLSearchParams(hash.replace(/^#/, ""));
  if (!relayKey(f.get("k")?.trim() ?? "") || !f.get("t")?.trim()) return null;
  const q = new URLSearchParams(search);
  const relay = q.get("relay")?.trim() ?? "";
  const hub = q.get("hub")?.trim() ?? "";
  if (!relay || !hub) return null;
  let url: URL;
  try {
    url = new URL(relay);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const safe = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!safe) return null;
  return `${url.origin}/pair/${encodeURIComponent(hub)}${hash.startsWith("#") ? hash : `#${hash}`}`;
}

/**
 * A redirected pill.link address typed or pasted whole (`…/connect?relay=<origin>&hub=<id>#k=…&t=…`): the relay link
 * it stands for, or null when it is no such address.
 */
export function pastedRelayLink(typed: string): string | null {
  const text = typed.trim();
  // A secret intake link is never a pairing link, whatever its fragment holds (VC-3, VC-2 Review 1 N3).
  if (secretAddress(text)) return null;
  const hash = text.indexOf("#");
  const query = text.indexOf("?");
  if (hash < 0 || query < 0 || query > hash) return null;
  return redirectedLink(text.slice(query, hash), text.slice(hash));
}

/** The address's query with a redirect's `relay` and `hub` taken out, any other parameter kept. */
export function withoutRelay(search: string): string {
  const q = new URLSearchParams(search);
  q.delete("relay");
  q.delete("hub");
  const left = q.toString();
  return left ? `?${left}` : "";
}

/** A pairing link's fragment (`#k=<hub key>&t=<token>`), or null. It never leaves the browser. */
export function pairingIn(hash: string): { k: string; t: string } | null {
  const f = new URLSearchParams(hash.replace(/^#/, ""));
  const k = f.get("k")?.trim() ?? "";
  const t = f.get("t")?.trim() ?? "";
  return k && t ? { k, t } : null;
}

/** Where a page is, as `location` says it. */
export interface Where {
  pathname: string;
  search: string;
  hash: string;
  href: string;
  /** The page's origin (`location.origin`); `"null"` for an opaque one. */
  origin?: string;
}

/** The address with a pairing link taken out: no fragment, no redirect's `relay` and `hub`, any other query kept. */
export function cleanAddress(at: Pick<Where, "pathname" | "search">): string {
  return at.pathname + withoutRelay(at.search);
}

/**
 * The clean address as a URL `history.replaceState` takes on this page: absolute on its own origin, so a path that
 * starts with `//` is never read as another host (`//x/` would be `https://x/`, which the browser refuses). With no
 * origin to stand on (an opaque one), the path's leading slashes fold into one instead.
 */
export function cleanUrl(at: Pick<Where, "pathname" | "search" | "origin">): string {
  const clean = cleanAddress(at);
  return at.origin && at.origin !== "null" ? at.origin + clean : clean.replace(/^\/+/, "/");
}

/**
 * The pairing link a page was opened at, taken out of its address at once: read whole (a pill.link relay link names
 * its relay and hub in its address, as `/pair/<hub>` or, after pill.link's redirect, as `?relay=<origin>&hub=<id>`),
 * then `replace` puts the clean address in its place (`history.replaceState`, given `cleanUrl`), so the link's secret
 * is never left in the address bar or the tab's history while it pairs. The link lives on in memory only, for this
 * try and its Retry. A `replace` that throws (a browser refusing the address) is let go: the link still pairs from
 * memory, and the start is never stopped by it. Null, and the address left as it is, when there is no pairing link.
 */
export function takeOpenedLink(at: Where, replace: (url: string) => void): { k: string; t: string; raw: string } | null {
  // The secret form's page is never a pairing: its `#k=…&t=…` is an intake token, taken by `takeSecretLink` alone.
  if (isSecretPage(at)) return null;
  const parts = pairingIn(at.hash);
  if (!parts) return null;
  const link = { ...parts, raw: redirectedLink(at.search, at.hash) ?? at.href };
  try {
    replace(cleanUrl(at));
  } catch (e) {
    console.warn(`pill.dev: the pairing link could not be taken out of the address: ${e instanceof Error ? e.name : String(e)}`);
  }
  return link;
}

/** pill.link: the relay a pairing link goes through with no question asked (`@pill/sync`'s `DEFAULT_RELAY`). */
export const DEFAULT_RELAY = "https://pill.link";

/** Whether an opened link is pill.link's own (`https://pill.link/pair/…`): the only one Pill's app opens from a tap (`applinks:pill.link`). */
export const throughPillLink = (link: { raw?: string }): boolean => !!link.raw?.startsWith(`${DEFAULT_RELAY}/pair/`);

/** The app's own static page, with no hub behind it: where pill.link sends a pairing link opened in a browser. */
export const APP_ORIGIN = "https://app.pill.link";

/** What a relay pairing link is checked as before it pairs: its canonical relay and the hub id its key gives. */
export interface RelayAsk {
  relay: string;
  hub: string;
}

/**
 * The relay a pairing link must be confirmed for: any but pill.link. A link through another relay (a self-hosted
 * one, or one a stranger made) never pairs on its own when opened: the screen shows where it goes, and waits. Fails
 * closed: only a direct link or pill.link itself goes on with no question, and a relay link missing its relay or hub
 * is an error, never a link that pairs unasked.
 */
export function relayToConfirm(parsed: { mode: string; relayUrl?: string; hubId?: string }): RelayAsk | null {
  if (parsed.mode !== "relay" || parsed.relayUrl === DEFAULT_RELAY) return null;
  if (!parsed.relayUrl || !parsed.hubId) throw new Error("a relay pairing link with no relay or hub");
  return { relay: parsed.relayUrl, hub: parsed.hubId };
}

/** A hub id as a person compares it: its first 8 characters. */
export function shortHub(hubId: string): string {
  return hubId.slice(0, 8);
}

/** The parts of a `pill.link/secret` link a page was opened at: the redirect's relay and hub, the fragment's key and token. */
export interface SecretLinkParts {
  relay: string;
  hub: string;
  k: string;
  t: string;
  origin: string;
}

/** The secret form's own origin (Spec Addendum): every address on it is a secret link's. */
export const SECRETS_HOST = "secrets.pill.link";

/**
 * Whether a fragment carries an intake token (`t=sit_…`, as the hub mints them: `sit_` and 64 hex digits). A pairing
 * token never starts so, so a fragment that does is never paired with, wherever it is found.
 */
export function intakeTokenIn(hash: string): boolean {
  const t = new URLSearchParams(hash.replace(/^#/, "")).get("t")?.trim() ?? "";
  return /^sit_/i.test(t);
}

/**
 * Whether typed, pasted or scanned text is a secret intake link: a path of `/secret` or `/secret/<hub>` (any case, on
 * any host), any address on `secrets.pill.link`, or a fragment holding an intake token. Never read as a pairing link,
 * by the sign-in page, a pasted address or a scanned code (VC-2 Review 1 N3; VC-3 Review 1 P2-1).
 */
export function secretAddress(text: string): boolean {
  const t = text.trim();
  const hash = t.indexOf("#");
  if (hash >= 0 && intakeTokenIn(t.slice(hash))) return true;
  const end = t.search(/[?#]/);
  const before = end < 0 ? t : t.slice(0, end);
  try {
    const url = new URL(before.includes("://") ? before : `https://${before}`);
    return isSecretPath(url.pathname) || url.hostname.toLowerCase() === SECRETS_HOST;
  } catch {
    return false;
  }
}

/** Whether a page is the secret form's: `/secret`, or `/secret/<hub>` (opened straight, before a relay's redirect). */
export const isSecretPath = (pathname: string): boolean => /^\/secret(\/[a-z2-7]{32})?\/?$/i.test(pathname);

/** Whether a page is a secret link's, by its path, its origin (`secrets.pill.link`) or an intake token in its fragment. */
export function isSecretPage(at: Pick<Where, "pathname" | "hash"> & { origin?: string }): boolean {
  if (isSecretPath(at.pathname) || intakeTokenIn(at.hash)) return true;
  try {
    return !!at.origin && at.origin !== "null" && new URL(at.origin).hostname.toLowerCase() === SECRETS_HOST;
  } catch {
    return false;
  }
}

/**
 * The secret intake link a page was opened at, taken out of its address at once, before anything is drawn or awaited
 * (wiki 1.2): its fragment's key and token, and a redirect's `relay` and `hub`, never stay in the address bar or the
 * tab's history; `replace` puts the page's own path in its place (any other query kept). A hub id in the path stands
 * for the query's: `/secret/<hub>` on a relay or a hub, `/<hub>` on the form's own origin (`secrets.pill.link`), where
 * a link with no `?relay=` goes through `defaultRelay`. The parts live on in memory only, for the form. Null, and the
 * address left alone, with no fragment.
 */
export function takeSecretLink(at: Where, replace: (url: string) => void, opts: { defaultRelay?: string } = {}): SecretLinkParts | null {
  const parts = pairingIn(at.hash);
  const strip = () => {
    try {
      replace(cleanUrl({ pathname: at.pathname, search: at.search, origin: at.origin }));
    } catch {
      // A browser refusing the address: the link is still read from memory, and the form goes on.
    }
  };
  // A link cut short (a messenger that stopped at `&`) still leaves the address: whatever fragment it held, a token
  // alone among it, never stays in the address bar or the tab's history.
  if (!parts) {
    if (at.hash && at.hash !== "#") strip();
    return null;
  }
  const q = new URLSearchParams(at.search);
  const inPath = (/^(?:\/secret)?\/([a-z2-7]{32})\/?$/i.exec(at.pathname)?.[1] ?? "").toLowerCase();
  const relay = q.get("relay")?.trim() || (opts.defaultRelay && !parts.k.startsWith("hpk_") ? opts.defaultRelay : "");
  const got = { relay, hub: q.get("hub")?.trim() || inPath, k: parts.k, t: parts.t, origin: at.origin ?? "" };
  strip();
  return got;
}

/**
 * A pairing link typed or pasted as the address (the sign-in page's paste, a scanned code): its fragment, and the
 * address it was made for (a relay link whole, the short `/pair/<hub>` one or the address pill.link redirected it to),
 * resolved against `here` (the page's own address). Null for anything else, and always for a secret intake link (its
 * path, `secrets.pill.link`, or a `sit_` token): that token is for the secret form alone (VC-3 Review 1 P2-1).
 * `scheme` puts a scheme on an address typed without one (the app passes `@pill/sync`'s `withScheme`; this module
 * imports nothing, as the secret form's bundle takes it).
 */
export function pairingLinkIn(
  typed: string,
  here: { href: string; origin: string },
  scheme: (address: string) => string = (address) => `https://${address}`,
): { link: { k: string; t: string; raw?: string }; at: string } | null {
  if (secretAddress(typed)) return null;
  const hash = typed.indexOf("#");
  if (hash < 0) return null;
  const parts = pairingIn(typed.slice(hash));
  if (!parts) return null;
  // Pasted after pill.link's redirect: its relay and hub are in the query, so it is read as the relay link it was.
  // Only a relay key goes to the relay: a direct `hpk_` link stays with the address it names.
  const redirected = pastedRelayLink(typed);
  if (redirected && relayKey(parts.k)) return { link: { ...parts, raw: redirected }, at: new URL(redirected).origin };
  const before = typed.slice(0, hash).trim();
  try {
    const at = before ? new URL(before.includes("://") ? before : scheme(before), here.href) : null;
    return { link: { ...parts, ...(at ? { raw: `${at.href}${typed.slice(hash)}` } : {}) }, at: at ? at.origin : here.origin };
  } catch {
    return null;
  }
}
