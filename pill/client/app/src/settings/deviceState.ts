// Which device this screen is, how screens reach the hub, and the way a new pairing link goes: read off the record and
// this device alone. No page here: the start of the app and the native bridge read these, and Devices (`Devices.tsx`)
// is fetched when it is opened.

import type { Row } from "@pill/sync";
import { str } from "../ui";

export type Via = "relay" | "tailscale" | "custom" | "local";

export { selfDevice } from "../shell/leave";

/** How screens reach the hub, as the record keeps it (`workspace.connection`). */
export function connectionOf(ws: Row | undefined) {
  const c = ((ws?.connection ?? {}) as Row) || {};
  const ts = (c.tailscale ?? {}) as Row;
  const lan = c.lan && typeof c.lan === "object" ? (c.lan as Row) : null;
  const relay = (c.relay ?? {}) as Row;
  return {
    local: str(c.local),
    /** The hub says how it stands on the local network: an earlier hub says nothing. */
    lanKnown: !!lan,
    /** The hub's address on the local network, while it listens beyond its own machine. */
    lanFound: str(lan?.found),
    lanOn: lan?.on !== false,
    /** The hub listens on its own machine alone: the setting that opens it to the network. */
    lanSetup: str(lan?.setup),
    tsFound: str(ts.found),
    tsOn: ts.on !== false,
    /** Tailscale runs and serves nothing to the hub: the line that makes it. */
    tsSetup: str(ts.setup),
    preferTailnet: c.prefer_tailnet !== false,
    custom: str(c.custom),
    relayOn: relay.on === true,
    relayAvailable: relay.available === true,
    /** The owner's own relay, when set; else pill.link's. */
    relayUrl: str(relay.url),
    /** The hub said its relay key: the relay can be turned on. */
    relayKeyed: relay.available === true && !!str(relay.hub_id) && !!str(relay.hub_key),
    /** On and keyed: a pairing link can go through it. */
    relayReady: relay.on === true && relay.available === true && !!str(relay.hub_id) && !!str(relay.hub_key),
  };
}

/**
 * The way a new link goes when none is picked (section 1.5, R13; the owner's ruling, 12 Dec 2026: pill.link is the
 * default everywhere): the relay when it is ready (on, with the hub's relay key), then the tailnet and the owner's address
 * in the order `prefer_tailnet` gives, and the local address last.
 */
export function defaultVia(c: ReturnType<typeof connectionOf>): Via {
  if (c.relayReady) return "relay";
  const ts = c.tsOn && !!c.tsFound;
  if (ts && c.custom) return c.preferTailnet ? "tailscale" : "custom";
  if (ts) return "tailscale";
  if (c.custom) return "custom";
  return "local";
}
