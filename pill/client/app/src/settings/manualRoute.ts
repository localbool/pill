// A way to the hub typed in by hand (Settings, Devices, This device): an address, a pairing link, or pill.link. The
// device's own token goes down it, never a link's: a link is read only for where it points and which hub it names.
// An address is asked which hub it is (`/pill.json`) before it is kept, to catch a typo; that is not what proves it.
// A typed way the hub does not list goes only end to end (`e2e`: the `/e2e` handshake, against the hub's Ed25519
// key), since any host can copy a `/pill.json`'s `hub_key` (`typedWay`).

import { directRoute, isLoopbackHost, isTailscaleIp, kindOfFeed, mixedContentBlocked, parsePairLink, pillJsonOf, relayRoute, wayOf, withScheme } from "@pill/sync";
import type { Route, RouteKind } from "@pill/sync";
import "../i18n/catalogs/en/settings";
import { t } from "../i18n/t";

/** What a typed way came to: the way, or why not (`anyway`: it could not be checked, and may be kept all the same). */
export type Typed = { route: Route } | { why: string; anyway?: Route };

export interface TypedCtx {
  /** The hub's `hpk_…` key, as its welcome said it. */
  hubKey: string | null;
  /** The hub's Ed25519 key, as its welcome (or the relay pairing) said it. */
  e2eKey: string | null;
  /** The hub's own relay way (`routesOf` of its connection), when it offers one. */
  relay: Route | null;
  /** The page is a secure context: a plain `ws://` way to another machine is refused by the browser. */
  secure: boolean;
  /** Reads a `/pill.json` (tests give their own). */
  fetchJson?: (url: string) => Promise<unknown>;
}

const PILL_LINK = "pill.link";

/** A `/pill.json`, read with nothing of this page's sent along, and no redirect followed. */
async function fetchJsonOf(url: string): Promise<unknown> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 4_000);
  try {
    const r = await fetch(url, { credentials: "omit", redirect: "error", cache: "no-store", signal: stop.signal });
    if (!r.ok) throw new Error(String(r.status));
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/** The address as typed, with a scheme: plain `http` for this machine, the local network and a Tailscale address, `https` for any other. */
export { withScheme };

/** What a typed way comes to: read, and for an address, asked which hub it is. */
export async function typedRoute(text: string, ctx: TypedCtx): Promise<Typed> {
  const typed = text.trim();
  if (!typed) return { why: t("settings.manualRoute.typeAddressPasteLink") };
  const read = ctx.fetchJson ?? fetchJsonOf;

  // A pairing link: where it points, and which hub it names. Its one-time token is never used.
  if (typed.includes("#") && /[#&]k=/.test(typed)) {
    // A plain http link to another machine: what the hub makes for its local network, which never pairs. A Tailscale
    // address does: WireGuard carries it encrypted.
    try {
      const at = new URL(typed.slice(0, typed.indexOf("#")));
      if (at.protocol === "http:" && !isLoopbackHost(at.hostname) && !isTailscaleIp(at.hostname)) {
        return { why: t("settings.manualRoute.plainHttpLinkWorksHubs") };
      }
    } catch {
      /* read below */
    }
    let link;
    try {
      link = await parsePairLink(typed);
    } catch {
      return { why: t("settings.manualRoute.linkCantReadCopyAgain") };
    }
    if (link.mode === "relay") {
      if (ctx.e2eKey && link.hubKey !== ctx.e2eKey) return { why: t("settings.manualRoute.linkAnotherHub") };
      return { route: relayRoute(link.relayUrl, link.hubKey, link.hubId) };
    }
    if (ctx.hubKey && link.hubKey !== ctx.hubKey) return { why: t("settings.manualRoute.linkAnotherHub") };
    return { route: directRoute(kindOf(link.feedUrl), link.hubUrl) };
  }

  // pill.link by name: the hub's own relay way, when it offers one.
  if (typed.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase() === PILL_LINK) {
    return ctx.relay ? { route: ctx.relay } : { why: t("settings.manualRoute.turnPillLinkRelayFirst") };
  }

  let url: URL;
  try {
    url = new URL(withScheme(typed));
  } catch {
    return { why: t("settings.manualRoute.isntAddress") };
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return { why: t("settings.manualRoute.useHttpHttpsAddress") };
  if (url.username || url.password) return { why: t("settings.manualRoute.leaveNamePasswordOutAddress") };
  let route: Route;
  try {
    route = directRoute(kindOf(url.href), url.href);
  } catch {
    return { why: t("settings.manualRoute.isntAddress") };
  }
  if (mixedContentBlocked(route, ctx.secure)) {
    return { why: t("settings.manualRoute.pageHttpsSoBrowserBlocks") };
  }
  let said: unknown;
  try {
    said = await read(pillJsonOf(route.url));
  } catch {
    return { why: t("settings.manualRoute.couldntReachAddress"), anyway: route };
  }
  const key = said && typeof said === "object" ? (said as { hub_key?: unknown }).hub_key : undefined;
  if (typeof key !== "string" || !key) return { why: t("settings.manualRoute.theresNoPillHubAddress") };
  if (ctx.hubKey && key !== ctx.hubKey) return { why: t("settings.manualRoute.addressAnotherHub") };
  return { route };
}

/** The kind an address reads as; never the relay. */
function kindOf(feed: string): Exclude<RouteKind, "relay"> {
  const k = kindOfFeed(feed);
  return k === "relay" ? "custom" : k;
}

/**
 * A typed way as it is kept: proved only end to end (`e2e`) unless it is one of the ways the hub lists (`listed`, by
 * where each goes), or this machine. A relay way proves the hub end to end already.
 */
export function typedWay(route: Route, listed: ReadonlySet<string>): Route {
  if (route.kind === "relay" || listed.has(wayOf(route))) return route;
  try {
    if (isLoopbackHost(new URL(route.url).hostname)) return route;
  } catch {
    /* not an address: kept as proved end to end */
  }
  return { ...route, e2e: true };
}
