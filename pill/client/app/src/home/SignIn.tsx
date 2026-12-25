// The sign-in page, drawn when this device holds no hub yet and the address it
// was opened from gives it none. The phone app scans a pairing code first, a
// pasted link one press away; a browser asks for the link or the address, and
// says what is wrong with it. Opened from a pairing link, it pairs instead
// (`Pairing`): the hub holds the request while a signed-in member approves or
// denies it (Settings, Devices), and this screen waits. A link through a relay
// other than pill.link pairs only once confirmed here. All of it stands in one
// frame (`Frame`): the words, the capsule, and what is done here at the foot, so
// from one state to the next only the words and the capsule's cap move.

import { Show, createSignal, flush, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { PairError, PairLinkError, isLoopbackHost, pageIsSecure, pair, pairRelay, parsePairLink, relayLineUrl, withScheme } from "@pill/sync";
import { Ic, LOCKUP } from "../ui";
import { Sweep } from "../kit/Making";
import { PairCapsule } from "./PairCapsule";
import type { CapStage } from "./PairCapsule";
import { QrScanError, getPlatform, isConnectOnly, parsePairingText } from "../platform";
import { LEGAL_LINKS } from "./legal";
import type { QrScanFault } from "../platform";
import { pairingLinkIn, relayKey, relayToConfirm, shortHub } from "./relayLink";
import type { RelayAsk } from "./relayLink";

export interface Config {
  url: string;
  token: string;
  /** The device this screen was paired as, when it paired by a link. */
  device?: string;
  /**
   * How it reaches the hub: at `url` (direct, the default: configs kept before the relay have no mode), or through a
   * pill.link relay, end to end to the hub's key. Then `url` only names the line.
   */
  mode?: "direct" | "relay";
  relayUrl?: string;
  hubId?: string;
  hubKey?: string;
}

/** A pairing link's parts: its hub key (`k`) and token (`t`), and the whole link when it was opened or pasted whole. */
export interface Link {
  k: string;
  t: string;
  raw?: string;
}

/** The relay a kept config goes through, or none (a direct line). */
export function relayOf(c: Config): { relayUrl: string; hubKey: string } | undefined {
  return c.mode === "relay" && c.relayUrl && c.hubKey ? { relayUrl: c.relayUrl, hubKey: c.hubKey } : undefined;
}

/**
 * A pill.link relay link: its key is the hub's Ed25519 key (43 characters of base64url), which only a relay link
 * carries. A direct link's is the hub's `hpk_…` key; any other key is read as a direct link, as every link was
 * before the relay.
 */
export const viaRelay = (link: Link) => relayKey(link.k);

/**
 * Why an address gave no hub: no answer, not an address, nothing there, an answer that is no pill.dev hub's, or a
 * hub that serves this app and hands no token by its address (`notPaired`: this screen pairs with a link first);
 * or why a pairing link did not pair: spent, made by another hub, denied, not approved in time, or tried too often.
 * `mixedContent`: a plain `http://` address to another machine (a Tailscale address, say), which a browser refuses
 * from an `https://` page before anything is sent: said as such, never as a hub not reached.
 */
export type Fault = "unreachable" | "invalid" | "missing" | "wrong" | "notPaired" | "unpaired" | "elsewhere" | "denied" | "late" | "throttled" | "badLink" | "mixedContent";

/**
 * Whether this page refuses plain `http://` to another machine: a browser's `https://` page does (mixed content); the
 * iOS and Android apps do not (their own transport rules let this machine, the local network and the tailnet through),
 * nor does a page loaded over `http` or the desktop app's own scheme.
 */
export function refusesPlain(): boolean {
  return !isConnectOnly() && pageIsSecure();
}

/** Whether an address is plain `http://` to another machine, which a page that `refusesPlain` never reaches. */
export function mixedContent(base: URL, refuses = refusesPlain()): boolean {
  return refuses && (base.protocol === "http:" || base.protocol === "ws:") && !isLoopbackHost(base.hostname);
}

/** A pairing fault the hub decided: the link is done with, and the screen signs in another way. */
export function refusedPairing(fault: Fault): boolean {
  return fault === "unpaired" || fault === "elsewhere" || fault === "denied" || fault === "late" || fault === "badLink";
}

/**
 * Whether what this page's own address said means it serves the app alone, with no hub behind it: app.pill.link on
 * Cloudflare Pages answers `/pill.json` with the app's own `index.html` (200, `wrong`), another static host with a
 * 404 (`missing`). Nothing is wrong there: the sign-in page opens with nothing said against the address, and says
 * where a pairing link is made.
 */
export function appOnly(fault: Fault | null): boolean {
  return fault === "wrong" || fault === "missing";
}

/**
 * What an address gives a device: its hub's line and the device's token, or what is wrong. `bare`: the hub's line
 * alone is enough (a pairing link brings the token), so an answer without a device token is still one. `signal` gives
 * the ask up: it ends as `unreachable` with nothing logged, and whoever gave it up reads no answer from it.
 */
export async function ask(address: string, bare = false, signal?: AbortSignal): Promise<Config | Fault> {
  let base: URL;
  try {
    // Typed without a scheme: plain http for this machine, the local network and a Tailscale address, https otherwise.
    base = new URL(address.includes("://") ? address : withScheme(address), location.href);
  } catch {
    return "invalid";
  }
  // Refused by the browser before it is sent: said as such, rather than as no answer.
  if (mixedContent(base)) return "mixedContent";
  let got: unknown;
  const at = new URL("/pill.json", base);
  // Nothing is said of an ask given up, however it ended.
  const warn = (said: string) => {
    if (!signal?.aborted) console.warn(`pill.dev: ${at.href}${said}`);
  };
  try {
    const res = await fetch(at, { cache: "no-store", signal });
    if (!res.ok) {
      warn(` answered ${res.status}`);
      // A server error (a proxy's 502, the watchdog's 503 while the hub restarts) is a hub not reached, not none.
      return res.status >= 500 ? "unreachable" : "missing";
    }
    // A page where a hub's answer should be (a static host's SPA fallback): no hub, and nothing to parse.
    if (/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) {
      warn(" answered a page, not a hub");
      return "wrong";
    }
    got = await res.json();
  } catch (e) {
    if (signal?.aborted) return "unreachable";
    warn(`: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof SyntaxError ? "wrong" : "unreachable";
  }
  const c = got as (Partial<Config> & { restarting?: unknown }) | null;
  // The watchdog's answer while the hub starts again: a hub, not reached yet.
  if (c?.restarting === true) return "unreachable";
  if (!c || typeof c.url !== "string") {
    warn(" gives no hub address");
    return "wrong";
  }
  // The hub itself: its address, and never a token by it. This screen pairs with a link from a signed-in one.
  if (!bare && typeof c.token !== "string") return "notPaired";
  const url = new URL(c.url, base);
  url.protocol = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol;
  return { url: url.href, token: typeof c.token === "string" ? c.token : "" };
}

/** This screen's system and browser, as the member approving it sees them: `iOS 26`, `Android 17`, `macOS`; `Safari`. */
export function deviceAbout(ua = navigator.userAgent): { os: string; client: string } {
  const v = (re: RegExp) => (ua.match(re)?.[1] ?? "").replace(/_/g, ".").split(".")[0];
  const os = /iPhone|iPad/.test(ua)
    ? `iOS ${v(/OS (\d+)[_.]/)}`.trim()
    : /Android/.test(ua)
      ? `Android ${v(/Android (\d+)/)}`.trim()
      : /Macintosh|Mac OS X/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  const client = /Edg\//.test(ua) ? "Edge" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return { os, client };
}

/** What this screen is called when it pairs, from what it is: `iPhone`, `iPad`, `Android phone`, `Mac`, `Chrome on Windows`. */
export function deviceName(ua = navigator.userAgent, touch = navigator.maxTouchPoints ?? 0): string {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  const os = /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return browser && os ? `${browser} on ${os}` : os || browser || "Browser";
}

/** A relay link whole, as it is read: as opened or pasted, or else made from the address it is for. */
function linkHref(link: Link, address: string): string {
  return link.raw ?? `${address.replace(/\/+$/, "")}${location.pathname}#k=${link.k}&t=${link.t}`;
}

/**
 * The relay a relay link must be confirmed for before it pairs (any but pill.link), with the hub id its key gives;
 * null for pill.link, a direct link, or a link that will not read. Throws for a relay link that reads with no relay
 * or hub (`relayToConfirm`, failing closed): the caller refuses it, never pairs it unasked.
 */
export async function relayAsk(link: Link, address = location.origin): Promise<RelayAsk | null> {
  if (!viaRelay(link)) return null;
  let parsed;
  try {
    parsed = await parsePairLink(linkHref(link, address));
  } catch {
    // Null only because a link that will not read never dials: `pairWith` reads the very same address (`linkHref`)
    // with the same parser, fails the same way, and says why (`badLink` or `elsewhere`) before any line is opened.
    return null;
  }
  return relayToConfirm(parsed);
}

/**
 * Pairs this screen with a link's token: the hub's line from the address it was opened from, then `pair` there.
 * `onWaiting` is called once the hub took the link and asks a signed-in member to approve this screen. A hub that
 * said no gives why (`refusedPairing`); a hub not reached gives `unreachable`, and the same link may be tried again.
 * `signal` gives the pairing up: its line closes, which ends the request at the hub, and it gives null whatever the
 * hub says after. An approval that crossed the cancel is dropped here, never a config.
 */
export async function pairWith(link: Link, address = location.origin, onWaiting?: () => void, signal?: AbortSignal): Promise<Config | Fault | null> {
  // Asked again after every wait: a call each time, so none is taken for the last one's answer.
  const givenUp = () => signal?.aborted === true;
  if (givenUp()) return null;
  const waiting = () => {
    if (!givenUp()) onWaiting?.();
  };
  const about = { ...deviceAbout(), onWaiting: waiting, signal };
  try {
    // A pill.link relay link: read whole (its relay and the hub's id are in its address), paired end to end.
    if (viaRelay(link)) {
      let parsed;
      try {
        parsed = await parsePairLink(linkHref(link, address));
      } catch (e) {
        if (givenUp()) return null;
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        return e instanceof PairLinkError && /another hub/i.test(e.message) ? "elsewhere" : "badLink";
      }
      if (givenUp()) return null;
      if (parsed.mode === "relay") {
        const got = await pairRelay(parsed, deviceName(), undefined, about);
        if (givenUp()) return null;
        if (got.hub_key !== parsed.hubKey) return "elsewhere";
        const c = got.connection;
        return { url: relayLineUrl(c), token: got.token, device: got.device, mode: "relay", relayUrl: c.relayUrl, hubId: c.hubId, hubKey: c.hubKey };
      }
    }
    // A direct link to another address (pasted, scanned, opened in the app) holds to the rule every other reader of
    // one does (`parsePairLink`): plain http only to this machine or the tailnet, never the local network or beyond.
    // A link at this page's own address (opened here, or pasted) pairs with it, as it always did: the page is there.
    if (address !== location.origin) {
      try {
        await parsePairLink(linkHref(link, address));
      } catch (e) {
        if (givenUp()) return null;
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        return "badLink";
      }
      if (givenUp()) return null;
    }
    const at = await ask(address, true, signal);
    if (givenUp()) return null;
    if (typeof at === "string") return at;
    const got = await pair(at.url, link.t, deviceName(), link.k, 15_000, about);
    if (givenUp()) return null;
    if (got.hub_key !== link.k) return "elsewhere";
    return { url: at.url, token: got.token, device: got.device };
  } catch (e) {
    if (givenUp() || (e instanceof PairError && e.aborted)) return null;
    const why = e instanceof Error ? e.message : String(e);
    if (!(e instanceof PairError && e.refused)) {
      console.warn(`pill.dev: the hub was not reached to pair: ${why}`);
      return "unreachable";
    }
    console.warn(`pill.dev: pairing refused: ${why}`);
    if (/another hub/.test(why)) return "elsewhere";
    if (/denied/.test(why)) return "denied";
    if (/in time/.test(why)) return "late";
    if (/too many/.test(why)) return "throttled";
    return "unpaired";
  }
}

const SAID: Record<Fault, string> = {
  unreachable: "No answer from this address",
  invalid: "Not an address",
  missing: "No workspace at this address",
  wrong: "This address isn’t a pill.dev hub",
  notPaired: "This screen isn’t paired yet",
  unpaired: "This pairing link has expired or was used",
  elsewhere: "This pairing link is for another hub",
  denied: "Pairing was denied",
  late: "Not approved in time",
  throttled: "Too many tries. Wait a minute.",
  badLink: "This pairing link isn’t complete",
  mixedContent: "Your browser blocks plain http from this https page. Open the http address directly, use its https address, or use the Pill app.",
};

/**
 * The frame the sign-in page and the pairing screens share. The lockup stands where the app's own does, so it does not
 * move as this screen signs in, and pill.dev's own pages (privacy, terms, support) are at the foot of each.
 */
function Frame(props: { phone: boolean; mode: "ink" | "paper"; children: JSX.Element }): JSX.Element {
  return (
    <div class="bd">
      <div class={{ scr: true, pd: true, gate: true, si: true, phn: props.phone }} data-mode={props.mode}>
        <header class="gth">
          <span class="wmk" role="img" aria-label="pill.dev" innerHTML={LOCKUP} />
        </header>
        {props.children}
        <nav class="gft" aria-label="pill.dev">
          {LEGAL_LINKS.map((l) => (
            <a href={l.href} target="_blank" rel="noopener noreferrer">
              {l.short}
            </a>
          ))}
        </nav>
      </div>
    </div>
  );
}

/**
 * A component's tries at a hub, one at a time: `begin` gives up the one before it, `abandon` the one under way, and the
 * component going does too. A try given up is aborted, which closes its line and its fetch, and is `over`: what it
 * still hears is not acted on, even an answer that was already in when it was given up.
 */
function oneTry(): { begin: () => { signal: AbortSignal; over: () => boolean }; abandon: () => void } {
  let attempt = 0;
  let current: AbortController | null = null;
  const abandon = () => {
    attempt++;
    const was = current;
    current = null;
    was?.abort();
  };
  onCleanup(abandon);
  const begin = () => {
    abandon();
    const mine = attempt;
    const { signal } = (current = new AbortController());
    return { signal, over: () => attempt !== mine || signal.aborted };
  };
  return { begin, abandon };
}

/**
 * Opened from a pairing link: pairs, then waits while a signed-in member approves this screen. A link through a
 * relay other than pill.link asks first, showing the relay and the hub it names: it pairs only once confirmed, and
 * Cancel drops it (`onCancel`). A hub not reached says so with Retry, which tries the same link again (kept in
 * memory: the address lost it as soon as it was read). A hub that said no hands over to the sign-in page (`onRefused`).
 *
 * Every state has Cancel, and Cancel ends the pairing on both sides: the line closes, so the hub drops the request and
 * the link, and the try is given up here, so an approval already on its way signs nothing in. So does this screen
 * going any other way, as when a newer link takes its place.
 */
export function Pairing(props: {
  link: Link;
  /** The hub's address the link is for: this page's own unless the link was pasted from another. */
  address?: string;
  phone: boolean;
  mode: "ink" | "paper";
  onSignedIn: (c: Config) => void;
  onRefused: (fault: Fault) => void;
  /** Cancel, in any state: the link is dropped, and the sign-in page opens. */
  onCancel: () => void;
  /** Whether it is connecting or waiting for an approval now, said as that changes. */
  onTrying?: (trying: boolean) => void;
}): JSX.Element {
  const [state, setState] = createSignal<"asking" | "waiting" | "confirm" | Fault>("asking", { ownedWrite: true });
  const [relay, setRelay] = createSignal<RelayAsk | null>(null, { ownedWrite: true });
  let confirmed = false;
  const { begin, abandon } = oneTry();
  // When this try began. Continue, Retry and Connect stand where Cancel comes, so the second click of a double one, or
  // a second tap, in its first `UNREAD_MS` gives nothing up. A key's press (no `detail`) is never one of those.
  let began = 0;
  const cancel = (e: MouseEvent) => {
    if (e.detail > 0 && e.timeStamp - began < UNREAD_MS) return;
    abandon();
    props.onCancel();
  };
  // It stops trying as it asks about a relay, or says a fault that Retry takes up again.
  const stop = (at: "confirm" | Fault) => {
    setState(at);
    props.onTrying?.(false);
  };
  const go = async () => {
    const { signal, over } = begin();
    began = performance.now();
    props.onTrying?.(true);
    setState("asking");
    if (!confirmed) {
      let asked: RelayAsk | null;
      try {
        asked = await relayAsk(props.link, props.address ?? location.origin);
      } catch (e) {
        if (over()) return;
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        props.onRefused("badLink");
        return;
      }
      if (over()) return;
      if (asked) {
        setRelay(asked);
        stop("confirm");
        return;
      }
    }
    const waiting = () => {
      if (!over()) setState("waiting");
    };
    const got = await pairWith(props.link, props.address ?? location.origin, waiting, signal);
    if (got === null || over()) return;
    if (typeof got !== "string") props.onSignedIn(got);
    // Refused by the hub, or by this page before anything was sent (another try here would be refused the same way):
    // the sign-in page, saying why.
    else if (refusedPairing(got) || got === "mixedContent") props.onRefused(got);
    else stop(got);
  };
  const connect = () => {
    confirmed = true;
    void go();
  };
  onSettled(() => void go());
  const fault = () => (state() === "asking" || state() === "waiting" || state() === "confirm" ? null : (state() as Fault));
  const cap = (): CapStage => (fault() ? "off" : state() === "confirm" ? "open" : state() === "waiting" ? "held" : "near");
  return (
    <Frame phone={props.phone} mode={props.mode}>
      <div class="gc gpr">
        <div class={{ "si-w": true, "si-k": state() !== "confirm" }}>
          <Show
            when={fault()}
            fallback={
              <Show
                when={state() === "confirm"}
                fallback={
                  // Connecting to the hub, then waiting for a signed-in device to approve this one: a hairline sweep
                  // under the words, never a dot. The name is the one the approval shows (Settings, Devices).
                  <div class="gpg" role="status" aria-live="polite">
                    <h1 class="gpw" data-pairing={state()}>
                      {state() === "waiting" ? "Waiting for approval" : "Connecting to hub…"}
                    </h1>
                    <Show when={state() === "waiting"}>
                      <p class="gph">Approve this screen on a signed-in device</p>
                      <p class="si-as">
                        It shows there as <b>{deviceName()}</b>
                      </p>
                    </Show>
                    <Sweep />
                  </div>
                }
              >
                <h1>Check this relay</h1>
                <p class="gph" id="rc-d">
                  This link pairs through a relay other than <b>pill.link</b>
                </p>
              </Show>
            }
          >
            <div role="alert">
              <h1 id="si-e">{fault() === "unreachable" ? "Hub unreachable" : SAID[fault()!]}</h1>
            </div>
            <Show when={fault() === "unreachable"}>
              <p class="gph">Check that the hub is running and this device is online</p>
            </Show>
          </Show>
        </div>
        <PairCapsule at={cap()} name={deviceName()} />
        <div class="si-a">
          <Show when={fault()}>
            <button type="button" class="btn pri si-b" onClick={() => void go()}>
              Retry
            </button>
          </Show>
          {/* One button from connecting to a fault, so it keeps its place and the focus a person gave it. Never focused as
              it comes: a stray Enter or Space gives nothing up. */}
          <Show when={state() !== "confirm"}>
            <button type="button" class="btn si-b" onClick={cancel}>
              Cancel
            </button>
          </Show>
          <Show when={state() === "confirm" && relay()}>{(r) => <RelayConfirm relay={r()} onConnect={connect} onCancel={cancel} />}</Show>
        </div>
      </div>
    </Frame>
  );
}

/**
 * A relay's origin in the pieces a line may end between: its scheme, each name of its host, and the last two with the
 * port as one, since whose relay it is is read there (`https://`, `relay.`, `harbour-studio.example:8443`). Joined, they
 * are the origin as it was.
 */
export function relayPieces(origin: string): { scheme: string; host: string[] } {
  const at = origin.indexOf("://");
  const scheme = at < 0 ? "" : origin.slice(0, at + 3);
  const names = origin.slice(scheme.length).split(".");
  return { scheme, host: [...names.slice(0, -2).map((n) => `${n}.`), names.slice(-2).join(".")] };
}

/** How long (ms) the relay's question is up before Connect takes a press: longer than a double tap, shorter than a read. */
const UNREAD_MS = 500;

/**
 * A relay other than pill.link, before it pairs: the relay's canonical origin and the hub its key names, both as
 * written, so a link someone else made is never followed unseen. Focus moves to the question as it opens (the
 * pairing line or a pasted address it replaces may have held it), so a screen reader says it, by the words over the
 * capsule (`rc-d`, Pairing's); never to Connect, so a stray Enter cannot confirm. Nor can a stray tap: on a phone
 * Connect stands where the sign-in page's Continue did, so a press in its first `UNREAD_MS` is let go.
 */
function RelayConfirm(props: { relay: RelayAsk; onConnect: () => void; onCancel: (e: MouseEvent) => void }): JSX.Element {
  let box: HTMLDivElement | undefined;
  // When it was first drawn; until then nobody has seen it.
  let shown = Infinity;
  onSettled(() => {
    box?.focus();
    const frame = requestAnimationFrame(() => (shown = performance.now()));
    return () => cancelAnimationFrame(frame);
  });
  // By when it was pressed, not when it is heard: a page busy drawing hears a tap late. One let go gives the focus a
  // press brings to Connect back to the question.
  const connect = (e: MouseEvent) => {
    if (e.timeStamp - shown < UNREAD_MS) box?.focus();
    else props.onConnect();
  };
  return (
    <div class="grc" data-relay-confirm="" role="group" aria-labelledby="rc-d" tabindex="-1" ref={(el) => (box = el)}>
      <div class="gkv">
        <div class="gkr">
          <span class="gkk">Relay</span>
          <span class="gkw">
            <code class="grv" id="rc-r" data-relay={props.relay.relay}>
              <span class="grs">{relayPieces(props.relay.relay).scheme}</span>
              {relayPieces(props.relay.relay).host.map((piece) => (
                <>
                  <wbr />
                  {/* one too long for a phone's line starts on its own, and breaks where it must */}
                  <span class={piece.length > 24 ? "grl" : "grh"}>{piece}</span>
                </>
              ))}
            </code>
          </span>
        </div>
        <div class="gkr">
          <span class="gkk">Hub</span>
          <span class="gkw">
            <code class="grv" data-hub={props.relay.hub} title={props.relay.hub}>
              {shortHub(props.relay.hub)}
            </code>
          </span>
        </div>
      </div>
      <div class="gra">
        <button type="button" class="btn pri si-b" aria-describedby="rc-d rc-r" onClick={connect}>
          Connect via this relay
        </button>
        <button type="button" class="btn si-b" onClick={(e) => props.onCancel(e)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * A pairing link typed or pasted as the address: its fragment, and the address it was made for (a relay link whole,
 * the short `/pair/<hub>` one or the address pill.link redirected it to).
 */
export function linkIn(typed: string): { link: Link; at: string } | null {
  // Read as `relayLink.ts` reads it (where it is tested): a secret intake link pasted here is never paired with.
  // Typed without a scheme: plain http for this machine, the local network and a Tailscale address (`withScheme`).
  return pairingLinkIn(typed, location, withScheme);
}

/**
 * A scanned code as a pairing link this screen pairs with: a pill.link or direct pairing link (or `pill://pair`), read
 * the way a pasted one is; null for anything else.
 */
export function scannedLink(text: string | null): { link: Link; at: string } | null {
  if (!text) return null;
  const t = parsePairingText(text);
  return t?.kind === "pair" ? linkIn(t.link) : null;
}

/** What the sign-in page says when the camera can't scan. */
export function scanFaultWords(why: QrScanFault): string {
  if (why === "denied") return `Pill can't use the camera. Allow it in this ${thisDevice()}'s settings, or use a pairing link.`;
  if (why === "unavailable") return "This device has no camera to scan with. Paste the pairing link instead.";
  // A scan already open, a share sheet of the app's up, or the scanner's present dropped by the system.
  if (why === "busy") return "Couldn't open the camera while something else is open. Close it and try again.";
  return "Couldn't open the camera. Try again, or paste the pairing link.";
}

/** What the phone app pairs, as its first screen names it. */
function thisDevice(): string {
  const name = deviceName();
  return /^(iPhone|iPad|Android)/.test(name) ? name : "device";
}

/**
 * The sign-in page. `fault`: what is wrong with `address`, or null when nothing is: a page served by a host with no
 * hub behind it (`appOnly`) opens with no address and says where a pairing link is made. With a camera (`scan`: the
 * phone app) the code is scanned first, and the field comes at a press; a browser shows the field at once.
 */
export function SignIn(props: { address: string; fault: Fault | null; phone: boolean; mode: "ink" | "paper"; onSignedIn: (c: Config) => void; onLink?: (link: Link, at: string) => void; scan?: boolean }): JSX.Element {
  const [fault, setFault] = createSignal<Fault | null>(props.fault);
  const [busy, setBusy] = createSignal(false);
  // The phone app pairs by its camera first: the pairing code a signed-in screen shows (Settings, Devices).
  const scans = () => props.scan ?? isConnectOnly();
  const [scanWhy, setScanWhy] = createSignal("");
  // Not allowed the camera: another scan is refused the same way, so the link is what is offered first. With none, no
  // scan is offered at all.
  const [camera, setCamera] = createSignal<"" | "denied" | "none">("");
  // The field: always there in a browser, on the phone app once asked for.
  const [asked, setAsked] = createSignal(false);
  const typing = () => !scans() || asked();
  const scan = async () => {
    // What was said of the last try, or of an address, is not said of this one.
    setScanWhy("");
    setFault(null);
    setCamera("");
    let text: string | null;
    try {
      text = await getPlatform().scanQr();
    } catch (e) {
      // The camera could not be used: said, so the button never seems to do nothing. With none, the field is the way.
      if (e instanceof QrScanError && e.reason === "unavailable") (setAsked(true), setCamera("none"));
      if (e instanceof QrScanError && e.reason === "denied") setCamera("denied");
      return void setScanWhy(scanFaultWords(e instanceof QrScanError ? e.reason : "error"));
    }
    // Cancelled: nothing to say.
    if (text === null) return;
    const got = scannedLink(text);
    if (!got || !props.onLink) return void setScanWhy("That code isn't a pairing link. Try again.");
    props.onLink(got.link, got.at);
  };
  let input: HTMLInputElement | undefined;
  /** From the code to the field: what was said of the one is not said of the other. */
  const type = () => {
    setScanWhy("");
    setFault(null);
    setAsked(true);
    // In the same press, or iOS keeps its keyboard down.
    flush();
    input?.focus();
  };
  // What was typed, kept as this page draws again: a fault said under it once emptied the field, and "Try again" then had
  // nothing to try. Null until something is: the page's own address, which may still be on its way.
  const [typed, setTyped] = createSignal<string | null>(null);
  // Where a pairing link is made: for a screen the hub serves unpaired, and always on a page with no hub behind it
  // (no address of its own), whatever went wrong there: a new pairing link is what it needs.
  // Never under a plain tailnet address this page refused: what it needs is the tailnet's https name, said above.
  const hint = () => fault() !== "mixedContent" && (fault() === "notPaired" || !props.address);
  // What was wrong is not said of the try under way: said again after it, it is heard again.
  const said = () => (busy() ? null : fault());
  // The address being asked, given up once a pairing link takes over or this page goes: its answer signs nothing in.
  const { begin, abandon } = oneTry();
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    // A pairing link, pasted: this screen pairs with it.
    const pasted = linkIn(input?.value.trim() ?? "");
    if (pasted && props.onLink) {
      abandon();
      return props.onLink(pasted.link, pasted.at);
    }
    const { signal, over } = begin();
    setBusy(true);
    const got = await ask(input?.value.trim() || props.address, false, signal);
    if (over()) return;
    setBusy(false);
    if (typeof got === "string") setFault(got);
    else props.onSignedIn(got);
  };
  return (
    <Frame phone={props.phone} mode={props.mode}>
      <form class="gc" onSubmit={submit}>
        <div class={{ "si-w": true, "si-t": !scans() && !hint() }}>
          <h1>{scans() ? `Pair this ${thisDevice()}` : "Sign in"}</h1>
          <Show
            when={scans()}
            fallback={
              <Show when={hint()}>
                <p class="gph si-mk" id="si-h">
                  Make a pairing link in <b>Settings, Devices</b> <span>on a signed-in screen</span>
                </p>
              </Show>
            }
          >
            <p class="gph" id="si-h">
              On a signed-in device, open{" "}
              <span class="si-at">
                <b>Settings</b>
                <Ic i="i-chev" />
                <b>Devices</b>
                <Ic i="i-chev" />
                <b>Pair a device</b>
              </span>
            </p>
          </Show>
        </div>
        <PairCapsule at={busy() ? "near" : "open"} name={deviceName()} />
        <div class="si-a">
          <Show when={scanWhy()}>
            <p class="si-n" role="status">
              <Ic i="i-fault" />
              <span>{scanWhy()}</span>
            </p>
          </Show>
          <Show
            when={typing()}
            fallback={
              <>
                <Show when={fault()}>
                  <p class="si-n" role="status">
                    <Ic i="i-fault" />
                    <span id="si-e">{SAID[fault()!]}</span>
                  </p>
                </Show>
                <button type="button" class={{ btn: true, "si-b": true, pri: camera() !== "denied" }} aria-describedby="si-h" onClick={() => void scan()}>
                  <Ic i="i-qr" />
                  Scan QR code
                </button>
                <button type="button" class={{ btn: true, "si-b": true, pri: camera() === "denied" }} onClick={() => type()}>
                  Use a pairing link
                </button>
              </>
            }
          >
            <label class="si-l" for="si-i">
              Pairing link or hub address
            </label>
            <div class="fld si-f">
              <input
                ref={(el) => (input = el)}
                id="si-i"
                type="text"
                inputmode="url"
                enterkeyhint="go"
                value={typed() ?? props.address}
                autocomplete="url"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                placeholder="https://pill.link/…"
                aria-invalid={said() ? "true" : undefined}
                aria-describedby={said() && hint() ? "si-e si-h" : said() ? "si-e" : hint() ? "si-h" : undefined}
                onInput={(e) => {
                  setTyped(e.currentTarget.value);
                  setFault(null);
                }}
              />
            </div>
            {/* One line for how it goes: a hairline sweep while the address is asked, then what was wrong. Its room is kept
                while there is neither, so nothing moves. */}
            <div class="si-s">
              <Show when={busy()}>
                <Sweep class="gst" />
              </Show>
              <Show when={said()}>
                <span class="frf" id="si-e" role="status">
                  {SAID[said()!]}
                </span>
              </Show>
            </div>
            <button type="submit" class="btn pri si-b" disabled={busy()} aria-busy={busy() ? "true" : undefined}>
              {busy() ? "Connecting…" : fault() === "unreachable" ? "Try again" : "Continue"}
            </button>
            <Show when={scans() && camera() !== "none"}>
              {/* It scans, as on the page before, and a scan given up comes back to the field with what was typed. Not
                  while an address is asked: its answer would land on the scan. */}
              <button type="button" class="btn si-b" disabled={busy()} onClick={() => void scan()}>
                <Ic i="i-qr" />
                Scan QR code
              </button>
            </Show>
          </Show>
        </div>
      </form>
    </Frame>
  );
}
