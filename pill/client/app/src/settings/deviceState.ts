// Which device this screen is, how screens reach the hub, and the way a new pairing link goes: read off the record and
// this device alone. No page here: the start of the app and the native bridge read these, and Devices (`Devices.tsx`)
// is fetched when it is opened.

import type { Row } from "@pill/sync";
import { fullTime } from "../attach/entityMeta";
import { ago } from "../kit/say";
import { str } from "../ui";
import { saysDate } from "./since";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";
import { factComma } from "./commas";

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

/** What a device runs: its system and what it runs in, where it said either. */
export const runsOf = (d: Row): string => [str(d.os), str(d.client)].filter(Boolean).join(factComma());

/** Whether a device can be a machine too: a phone or a tablet never is. */
export const mayBeMachine = (d: Row): boolean => !/^(iOS|iPadOS|Android)\b/.test(str(d.os));

/**
 * The machines a device may be said to run on, by name: those with their access, never a cloud sandbox nor a server an
 * agent made for itself. The one it is linked to (`linked`) stays listed whatever it is.
 */
export function linkableMachines(nodes: readonly Row[], linked: string): Row[] {
  return nodes.filter((n) => str(n.id) === linked || (!n.revoked && !n.sandbox && !n.agent_managed)).sort((a, b) => str(a.name).localeCompare(str(b.name)));
}

// When devices were last active. `kept`, in each below: whether the hub this screen is on says it keeps that
// (`hasFeature("device_last_active")`). Where it does not, a row's `connected` and `last_seen` are not read at all: this
// device may still hold them from a newer hub, and one from before them would never take back either.

/** When a device was last seen, by the hub's clock: 0 when no hub has kept it yet. */
const seenAt = (d: Row): number => {
  const at = d.last_seen;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : 0;
};

/**
 * When a device was last active, as every list of devices says it: "Active now" for this device or one with a line to
 * the hub open, else how long ago (`title`: the moment in full; within a minute, "Just now", for it is kept no closer
 * than that; from a week on, the date), else nothing (`text` empty: not connected since the hub began to keep it). On a
 * hub that does not keep it, "Now" for this device and nothing for any other.
 */
export function deviceActivityOf(d: Row, here: boolean, now: number, kept: boolean): { active: boolean; text: string; title: string } {
  if (!kept) return { active: false, text: here ? t("fleet.deviceState.now") : "", title: "" };
  if (here || d.connected === true) return { active: true, text: t("fleet.deviceState.activeNow"), title: "" };
  const at = seenAt(d);
  if (!at) return { active: false, text: "", title: "" };
  return { active: false, text: ago(at, now), title: fullTime(at) };
}

/** Whether how long ago `deviceActivityOf` says of a device last seen is its date by now. */
export const deviceSaidAsDate = (d: Row, now: number): boolean => saysDate(seenAt(d), now);

/**
 * Devices in the order they are listed: this one, the others active now by name, then the last active first; those
 * never seen, by name, last. On a hub that does not keep it, this one and then the others by name.
 */
export function sortDevices(list: readonly Row[], selfId: string, kept: boolean): Row[] {
  const rank = (d: Row) => (d.id === selfId ? 0 : !kept ? 3 : d.connected === true ? 1 : seenAt(d) ? 2 : 3);
  return [...list].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? seenAt(b) - seenAt(a) : 0) || str(a.name).localeCompare(str(b.name)));
}

/**
 * A device's second line where its end says something else (Notifications): what it runs, then that it is this one or
 * when it was last active, so two of one name are told apart. `macOS 26, Safari, last active 14 min ago`.
 */
export function deviceLineOf(d: Row, here: boolean, now: number, kept: boolean): string {
  if (!kept) return here ? t("fleet.deviceState.device") : "";
  const a = deviceActivityOf(d, here, now, kept);
  const when = here ? t("fleet.deviceState.device2") : a.active || !a.text ? a.text : t("fleet.deviceState.lastActive", { text: a.text });
  const line = [runsOf(d), when.replace(/Active now|Just now/, (w) => w.toLowerCase())].filter(Boolean).join(factComma());
  return line.replace(/^(this|active|last) /, (w) => w[0]!.toUpperCase() + w.slice(1));
}
