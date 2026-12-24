// The sign-in page (board 10i, "In the app: the address first"), drawn when
// this device holds no hub yet and the address it was opened from gives it
// none: the address, and what is wrong with it. Opened from a pairing link, it
// pairs instead (`Pairing`): the hub holds the request while a signed-in member
// approves or denies it (Settings, Devices), and this screen waits. A link
// through a relay other than pill.link pairs only once confirmed here.

import { Show, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { PairError, PairLinkError, isLoopbackHost, pageIsSecure, pair, pairRelay, parsePairLink, relayLineUrl, withScheme } from "@pill/sync";
import { LOCKUP } from "../ui";
import { Sweep } from "../kit/Making";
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
 * alone is enough (a pairing link brings the token), so an answer without a device token is still one.
 */
export async function ask(address: string, bare = false): Promise<Config | Fault> {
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
  try {
    const res = await fetch(at, { cache: "no-store" });
    if (!res.ok) {
      console.warn(`pill.dev: ${at.href} answered ${res.status}`);
      // A server error (a proxy's 502, the watchdog's 503 while the hub restarts) is a hub not reached, not none.
      return res.status >= 500 ? "unreachable" : "missing";
    }
    // A page where a hub's answer should be (a static host's SPA fallback): no hub, and nothing to parse.
    if (/^text\/html\b/i.test(res.headers.get("content-type") ?? "")) {
      console.warn(`pill.dev: ${at.href} answered a page, not a hub`);
      return "wrong";
    }
    got = await res.json();
  } catch (e) {
    console.warn(`pill.dev: ${at.href}: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof SyntaxError ? "wrong" : "unreachable";
  }
  const c = got as (Partial<Config> & { restarting?: unknown }) | null;
  // The watchdog's answer while the hub starts again: a hub, not reached yet.
  if (c?.restarting === true) return "unreachable";
  if (!c || typeof c.url !== "string") {
    console.warn(`pill.dev: ${at.href} gives no hub address`);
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
 */
export async function pairWith(link: Link, address = location.origin, onWaiting?: () => void): Promise<Config | Fault> {
  const about = { ...deviceAbout(), onWaiting: () => onWaiting?.() };
  try {
    // A pill.link relay link: read whole (its relay and the hub's id are in its address), paired end to end.
    if (viaRelay(link)) {
      let parsed;
      try {
        parsed = await parsePairLink(linkHref(link, address));
      } catch (e) {
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        return e instanceof PairLinkError && /another hub/i.test(e.message) ? "elsewhere" : "badLink";
      }
      if (parsed.mode === "relay") {
        const got = await pairRelay(parsed, deviceName(), undefined, about);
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
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        return "badLink";
      }
    }
    const at = await ask(address, true);
    if (typeof at === "string") return at;
    const got = await pair(at.url, link.t, deviceName(), link.k, 15_000, about);
    if (got.hub_key !== link.k) return "elsewhere";
    return { url: at.url, token: got.token, device: got.device };
  } catch (e) {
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
 * Opened from a pairing link: pairs, then waits while a signed-in member approves this screen. A link through a
 * relay other than pill.link asks first, showing the relay and the hub it names: it pairs only once confirmed, and
 * Cancel drops it (`onCancel`). A hub not reached says so with Retry, which tries the same link again (kept in
 * memory: the address lost it as soon as it was read). A hub that said no hands over to the sign-in page
 * (`onRefused`).
 */
export function Pairing(props: {
  link: Link;
  /** The hub's address the link is for: this page's own unless the link was pasted from another. */
  address?: string;
  phone: boolean;
  mode: "ink" | "paper";
  onSignedIn: (c: Config) => void;
  onRefused: (fault: Fault) => void;
  /** Cancel on the relay's question: the link is dropped, and the sign-in page opens. */
  onCancel: () => void;
}): JSX.Element {
  const [state, setState] = createSignal<"asking" | "waiting" | "confirm" | Fault>("asking", { ownedWrite: true });
  const [relay, setRelay] = createSignal<RelayAsk | null>(null, { ownedWrite: true });
  let confirmed = false;
  const go = async () => {
    setState("asking");
    if (!confirmed) {
      let asked: RelayAsk | null;
      try {
        asked = await relayAsk(props.link, props.address ?? location.origin);
      } catch (e) {
        console.warn(`pill.dev: not a pairing link: ${e instanceof Error ? e.message : String(e)}`);
        props.onRefused("badLink");
        return;
      }
      if (asked) {
        setRelay(asked);
        setState("confirm");
        return;
      }
    }
    const got = await pairWith(props.link, props.address ?? location.origin, () => setState("waiting"));
    if (typeof got !== "string") props.onSignedIn(got);
    // Refused by the hub, or by this page before anything was sent (another try here would be refused the same way):
    // the sign-in page, saying why.
    else if (refusedPairing(got) || got === "mixedContent") props.onRefused(got);
    else setState(got);
  };
  const connect = () => {
    confirmed = true;
    void go();
  };
  onSettled(() => void go());
  const fault = () => (state() === "asking" || state() === "waiting" || state() === "confirm" ? null : (state() as Fault));
  return (
    <div class="bd">
      <div class={{ scr: true, pd: true, gate: true, phn: props.phone }} data-mode={props.mode}>
        <header class="gth">
          <span class="wmk" role="img" aria-label="pill.dev" innerHTML={LOCKUP} />
        </header>
        <div class="gc gpr">
          <h1>Sign in</h1>
          <Show
            when={fault()}
            fallback={
              <Show
                when={state() === "confirm" && relay()}
                fallback={
                  // Connecting to the hub, then waiting for a signed-in device to approve this one: a hairline sweep
                  // under the words, never a dot.
                  <div class="gpg" role="status" aria-live="polite">
                    <p class="gpw" data-pairing={state()}>
                      {state() === "waiting" ? "Waiting for approval" : "Connecting to hub…"}
                    </p>
                    <Sweep />
                    <Show when={state() === "waiting"}>
                      <p class="gph">Approve this screen on a signed-in device</p>
                    </Show>
                  </div>
                }
              >
                {(r) => <RelayConfirm relay={r()} onConnect={connect} onCancel={() => props.onCancel()} />}
              </Show>
            }
          >
            <p class="frf" id="si-e" role="alert">
              {fault() === "unreachable" ? "Hub unreachable" : SAID[fault()!]}
            </p>
            <button type="button" class="btn pri" onClick={() => void go()}>
              Retry
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}

/**
 * A relay other than pill.link, before it pairs: the relay's canonical origin and the hub its key names, both as
 * written, so a link someone else made is never followed unseen. Focus moves to the question as it opens (the
 * pairing line or a pasted address it replaces may have held it), so a screen reader says it; never to Connect, so
 * a stray Enter cannot confirm.
 */
function RelayConfirm(props: { relay: RelayAsk; onConnect: () => void; onCancel: () => void }): JSX.Element {
  let box: HTMLDivElement | undefined;
  onSettled(() => box?.focus());
  return (
    <div class="grc" data-relay-confirm="" role="group" aria-labelledby="rc-d" tabindex="-1" ref={(el) => (box = el)}>
      <p class="gpw" id="rc-d">
        This link pairs through a relay other than pill.link
      </p>
      <div class="gkv">
        <div class="gkr">
          <span class="gkk">Relay</span>
          <span class="gkw">
            <code class="grv" id="rc-r" data-relay={props.relay.relay}>
              {props.relay.relay}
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
        <button type="button" class="btn pri" aria-describedby="rc-d rc-r" onClick={() => props.onConnect()}>
          Connect via this relay
        </button>
        <button type="button" class="btn" onClick={() => props.onCancel()}>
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
  if (why === "denied") return "Pill can't use the camera. Allow camera access in Settings, or paste the pairing link.";
  if (why === "unavailable") return "This device has no camera to scan with. Paste the pairing link instead.";
  // A scan already open, a share sheet of the app's up, or the scanner's present dropped by the system.
  if (why === "busy") return "Couldn't open the camera while something else is open. Close it and try again.";
  return "Couldn't open the camera. Try again, or paste the pairing link.";
}

/**
 * The sign-in page. `fault`: what is wrong with `address`, or null when nothing is: a page served by a host with no
 * hub behind it (`appOnly`) opens with no address and says where a pairing link is made.
 */
export function SignIn(props: { address: string; fault: Fault | null; phone: boolean; mode: "ink" | "paper"; onSignedIn: (c: Config) => void; onLink?: (link: Link, at: string) => void; scan?: boolean }): JSX.Element {
  const [fault, setFault] = createSignal<Fault | null>(props.fault);
  const [busy, setBusy] = createSignal(false);
  // The phone app pairs by its camera first: the pairing code a signed-in screen shows (Settings, Devices).
  const scans = () => props.scan ?? isConnectOnly();
  const [scanWhy, setScanWhy] = createSignal("");
  const scan = async () => {
    setScanWhy("");
    let text: string | null;
    try {
      text = await getPlatform().scanQr();
    } catch (e) {
      // The camera could not be used: said, so the button never seems to do nothing.
      return void setScanWhy(scanFaultWords(e instanceof QrScanError ? e.reason : "error"));
    }
    // Cancelled: nothing to say.
    if (text === null) return;
    const got = scannedLink(text);
    if (!got || !props.onLink) return void setScanWhy("That code isn't a pairing link. Try again.");
    props.onLink(got.link, got.at);
  };
  let input: HTMLInputElement | undefined;
  // Where a pairing link is made: for a screen the hub serves unpaired, and always on a page with no hub behind it
  // (no address of its own), whatever went wrong there: a new pairing link is what it needs.
  // Never under a plain tailnet address this page refused: what it needs is the tailnet's https name, said above.
  const hint = () => fault() !== "mixedContent" && (fault() === "notPaired" || !props.address);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy()) return;
    // A pairing link, pasted: this screen pairs with it.
    const pasted = linkIn(input?.value.trim() ?? "");
    if (pasted && props.onLink) return props.onLink(pasted.link, pasted.at);
    setBusy(true);
    const got = await ask(input?.value.trim() || props.address);
    setBusy(false);
    if (typeof got === "string") setFault(got);
    else props.onSignedIn(got);
  };
  return (
    <div class="bd">
      <div class={{ scr: true, pd: true, gate: true, phn: props.phone }} data-mode={props.mode}>
        <header class="gth">
          <span class="wmk" role="img" aria-label="pill.dev" innerHTML={LOCKUP} />
        </header>
        <form class="gc" onSubmit={submit}>
          <h1>Sign in</h1>
          <Show when={scans()}>
            <div class="gsc">
              <button type="button" class="btn pri" onClick={() => void scan()}>
                Scan QR code
              </button>
              <Show when={scanWhy()}>
                <span class="frf" role="status">
                  {scanWhy()}
                </span>
              </Show>
            </div>
          </Show>
          <div class="gkv gkf">
            <div class="gkr ger">
              <span class="gkk" aria-hidden="true">
                Address
              </span>
              <span class="gkw">
                <label class="fld">
                  <span class="sr">Address</span>
                  <input
                    ref={(el) => (input = el)}
                    type="text"
                    inputmode="url"
                    value={props.address}
                    autocomplete="url"
                    autocapitalize="off"
                    autocorrect="off"
                    spellcheck="false"
                    aria-invalid={fault() ? "true" : undefined}
                    aria-describedby={fault() && hint() ? "si-e si-h" : fault() ? "si-e" : hint() ? "si-h" : undefined}
                    onInput={() => setFault(null)}
                  />
                </label>
                <Show when={fault()}>
                  <span class="frf" id="si-e" role="status">
                    {SAID[fault()!]}
                  </span>
                </Show>
                <Show when={hint()}>
                  <span class="gph q" id="si-h">
                    Make a pairing link in Settings, Devices on a signed-in screen
                  </span>
                </Show>
              </span>
            </div>
          </div>
          <button type="submit" class={scans() ? "btn" : "btn pri"} disabled={busy()} aria-busy={busy() ? "true" : undefined}>
            {busy() ? "Connecting…" : fault() === "unreachable" ? "Try again" : "Continue"}
          </button>
          {/* Asking the address: a hairline sweep under Continue, its row kept while idle so nothing moves. */}
          <Sweep class={busy() ? "gst" : "gst off"} />
        </form>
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
