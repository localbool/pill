// A web page a View opens outside Pill (Kit 3 W6: `pill.open({ kind: "url", id: "https://…" })`, `view_open_links`).
//
// A View runs in a sandbox with no way out, and an address carries whatever the View puts in it: opening one is a way
// out, so it is the member's to say. The bridge has checked the address (`linkUrl`) and that a press in the View is behind
// it, one for each page; the host has checked that the hub offers it and that the browser counts a press as under way
// (`viewHost.ts`). Here the member is asked, `Open github.com?` with the whole address, the first time a View opens a
// site, and may say `Always from this view`. Pill's own addresses are refused, whichever of them this app stands on.
//
// What was always allowed is kept for the member, the View and the host (its port too), and holds only while the same
// author goes on publishing the View: a version by anyone else starts another run (`ViewRow.author_since`), whose first
// version is another, so what was allowed before is never found again, even if the first author publishes after. A View
// whose author the hub does not know, and an earlier version looked at, is asked each time and keeps nothing. So is an
// address that names no site for good (an IP address, `localhost`: another machine by tomorrow), and any in a browser
// that opens a window only while it handles the press itself (WebKit's): the press in a View comes over its port, so
// there only the ask's own `Open` can, and nothing is promised for the next time.
//
// It is kept on this device, in the app's own storage, which a View's frame (an opaque origin) cannot reach. Never in the
// member's own store of the View: `pill.store` writes that one, so a View could allow itself. About this view lists it,
// each site with its Remove (`allowedHosts`, `disallow`); signing the device out clears it (`clearAllViewLinks`).

/** What a View shows as it asks: nothing of it changes between the ask and the answer, or the answer opens nothing. */
export interface LinkFrom {
  member: string | null;
  page: string;
  /** The version in the frame. */
  version: number;
  /** The first version of its author's run; null where nothing may be kept (nobody known, a preview). */
  since: number | null;
}

/** What the member is asked: the site by its host, the whole address, and whether `Always from this view` is offered. */
export interface LinkAsk {
  host: string;
  url: string;
  keep: boolean;
}
export type LinkChoice = "once" | "always";

export interface LinkDeps {
  /** The View on screen now; null once it left, its address moved on, or the App lock is up. */
  from(): LinkFrom | null;
  /**
   * Asks the member. `go` is called in their own press, before anything else runs (a browser opens a window for that
   * press alone), and answers whether the page opened. Answers false where nothing was opened.
   */
  ask(a: LinkAsk, go: (choice: LinkChoice) => boolean): Promise<boolean>;
  /**
   * Pill's own way out (`openPage`): the person's browser, with no opener and no referrer. Answers whether it was asked
   * for: a browser never says whether it opened one with no opener (`window.open` gives null either way).
   */
  open(url: string): boolean;
  /** Whether a page opens now with no press of the member's on Pill itself: only then is any site opened with no ask. */
  opensUnasked(): boolean;
  /** Every address of Pill's the app knows of (`pillAddresses`). */
  own(): readonly string[];
  store?: Pick<Storage, "getItem" | "setItem"> | null;
}

/** Where a member's allowed sites are kept on this device. */
export const allowedKey = (member: string): string => `pill.view_links.${member}`;
/** The most Views and sites of one View kept: past them the oldest go, and are asked about again. */
export const VIEWS_KEPT = 200;
export const HOSTS_KEPT = 100;

/** One View's allowed sites, in the run of its author they were allowed in. */
interface Allowed {
  page: string;
  since: number;
  hosts: string[];
}

function deviceStore(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** What is kept, oldest first; anything that is not as this file writes it is nothing. */
function readAllowed(store: LinkDeps["store"], member: string): Allowed[] {
  try {
    const kept: unknown = JSON.parse(store?.getItem(allowedKey(member)) ?? "[]");
    if (!Array.isArray(kept)) return [];
    return (kept as Partial<Allowed>[]).filter((a): a is Allowed => typeof a?.page === "string" && Number.isInteger(a.since) && (a.since as number) > 0 && Array.isArray(a.hosts) && a.hosts.every((h) => typeof h === "string"));
  } catch {
    return [];
  }
}

/** Whether the version in the frame is of its author's run: one from before it may be another's work. */
const known = (f: LinkFrom): f is LinkFrom & { member: string; since: number } => !!f.member && f.since !== null && f.version >= f.since;

/** Whether the member always allows the View this host. */
export function allows(store: LinkDeps["store"], f: LinkFrom, host: string): boolean {
  return known(f) && readAllowed(store, f.member).some((a) => a.page === f.page && a.since === f.since && a.hosts.includes(host));
}

/** Keeps a host for the View; what was kept for it under another author goes. */
export function allow(store: LinkDeps["store"], f: LinkFrom, host: string): void {
  if (!known(f)) return;
  const all = readAllowed(store, f.member);
  const had = all.find((a) => a.page === f.page && a.since === f.since)?.hosts ?? [];
  const mine: Allowed = { page: f.page, since: f.since, hosts: [...had.filter((h) => h !== host), host].slice(-HOSTS_KEPT) };
  try {
    store?.setItem(allowedKey(f.member), JSON.stringify([...all.filter((a) => a.page !== f.page), mine].slice(-VIEWS_KEPT)));
  } catch {
    // Not kept (a full or refused store): asked about again.
  }
}

/** The sites the View on screen may open with no ask, as About this view lists them: those of its author's run now. */
export function allowedHosts(f: Pick<LinkFrom, "member" | "page" | "since">, store: LinkDeps["store"] = deviceStore()): string[] {
  return f.member && f.since !== null ? (readAllowed(store, f.member).find((a) => a.page === f.page && a.since === f.since)?.hosts ?? []) : [];
}

/** Takes one of a View's sites back: asked about again from then on. */
export function disallow(f: Pick<LinkFrom, "member" | "page">, host: string, store: LinkDeps["store"] = deviceStore()): void {
  if (!f.member) return;
  const left = readAllowed(store, f.member).map((a) => (a.page === f.page ? { ...a, hosts: a.hosts.filter((h) => h !== host) } : a));
  try {
    store?.setItem(allowedKey(f.member), JSON.stringify(left.filter((a) => a.hosts.length)));
  } catch {
    // A store that cannot be written keeps it; the list shows it still.
  }
}

/** Forgets every site allowed on this device, whoever allowed it: signed out, a sign-in after it is asked about each. */
export function clearAllViewLinks(store: Pick<Storage, "key" | "length" | "removeItem"> | null = deviceStore()): void {
  if (!store) return;
  const names: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(allowedKey(""))) names.push(k);
  }
  for (const k of names) store.removeItem(k);
}

/** A host by its name alone: `pill.tail.` is `pill.tail`, spelled whole. */
const bare = (hostname: string): string => hostname.toLowerCase().replace(/\.+$/, "");
const PORTS: Readonly<Record<string, string>> = { "http:": "80", "ws:": "80", "https:": "443", "wss:": "443" };
/** Where an address goes: its host and port, however it is asked (a hub's feed is `wss:`). Null for one of no server's (`capacitor:`). */
function whereOf(address: string): string | null {
  try {
    const u = new URL(address);
    return PORTS[u.protocol] ? `${bare(u.hostname)}:${u.port || PORTS[u.protocol]}` : null;
  } catch {
    return null;
  }
}

/** What an app keeps of its hub, and what its line says of it: only where each way goes. */
export interface HubWays {
  url?: string;
  relayUrl?: string;
  routes?: ReadonlyArray<{ url?: string; relay?: { relayUrl?: string } }>;
}

/**
 * Pill's addresses as this app knows them: the page's own, and each way to its hub, on or off (`hubConfig`, the line's
 * `routes`), with the relay it goes through. The page's own is the hub's only in a browser on it: the desktop app stands on
 * this computer's, and a phone's on none.
 */
export function pillAddresses(here: string, ...hubs: ReadonlyArray<HubWays | null | undefined>): string[] {
  const ways = hubs.flatMap((h) => (h ? [h.url, h.relayUrl, ...(h.routes ?? []).flatMap((r) => [r.url, r.relay?.relayUrl])] : []));
  return [here, ...ways].filter((a): a is string => !!a);
}

/** Whether an address is Pill's own: at `pill.link` or under it, or at one of `own`. */
export function isPills(url: string, own: readonly string[]): boolean {
  const host = bare(new URL(url).hostname);
  if (host === "pill.link" || host.endsWith(".pill.link")) return true;
  const at = whereOf(url);
  return own.some((a) => whereOf(a) === at);
}

/** Whether a host is a site's name, and not wherever an IP address or `localhost` goes today. */
function namesASite(hostname: string): boolean {
  const host = bare(hostname);
  return !host.startsWith("[") && !/^\d+(\.\d+){3}$/.test(host) && host !== "localhost" && !host.endsWith(".localhost");
}

const same = (a: LinkFrom, b: LinkFrom | null): boolean => !!b && a.member === b.member && a.page === b.page && a.version === b.version && a.since === b.since;

/** Opens an address the bridge checked, for the View on screen: at once where its site is allowed, else once the member says so. */
export function makeLinks(d: LinkDeps): (url: string, pressed: () => Promise<void>) => Promise<boolean> {
  const store = d.store === undefined ? deviceStore() : d.store;
  return async (url, pressed) => {
    const from = d.from();
    if (!from) return false;
    const { host, hostname } = new URL(url);
    // Pill's own pages are opened by what they show, never by an address: one may pair a device or act as it opens.
    if (isPills(url, d.own())) throw new Error("pill.open opens Pill's own pages by their kind and id, not by an address");
    await pressed();
    // Another version may have come meanwhile, and what its author is allowed is not this one's.
    if (!same(from, d.from())) return false;
    const keep = known(from) && namesASite(hostname) && d.opensUnasked();
    if (keep && allows(store, from, host)) return d.open(url);
    return d.ask({ host, url, keep }, (choice) => {
      // The View left, moved on or was published again while it was asked about: what was said is not of what is there now.
      if (!same(from, d.from())) return false;
      if (keep && choice === "always") allow(store, from, host);
      return d.open(url);
    });
  };
}
