// Every time zone picker in the app: the zones the browser knows, with Auto-detect (System) first. Auto-detect is
// this device's zone, kept on the device per picker, and shown only once picked there. Once picked on a device, the
// picker sends that device's zone whenever the zone in use is another one. Unset, a picker shows the zone that
// actually applies: the hub's own zone where it offers one (Usage), else the zone in use (System's UTC).

import { createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Select } from "../Select";
import { AUTO_ZONE, hubZoneName, systemZone, zoneOptions, zoneShown } from "./zoneList";

export { AUTO_ZONE, AUTO_ZONE_NAME, ZONES, hubZoneName, systemZone, zoneOptions, zoneShown } from "./zoneList";

const KEY = "pill.tz.auto.";
const stored = (key: string): boolean | null => {
  try {
    const v = localStorage.getItem(KEY + key);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
};
const store = (key: string, on: boolean) => {
  try {
    localStorage.setItem(KEY + key, on ? "1" : "0");
  } catch {
    // A device that keeps nothing: Auto-detect lasts until the screen closes.
  }
};

/**
 * A time zone picker. `value`: the saved zone, empty when none is. `inUse`: the zone that applies while none is
 * saved. `hubDefault`: unset is offered as the hub's own zone (`inUse`), and picking it unsets the zone again.
 * `ready`: the saved zone has been read, so Auto-detect may send the device's zone.
 */
export function ZoneSelect(props: { id: string; name: string; value: string; inUse?: string; hubDefault?: boolean; ready: boolean; onChange: (zone: string) => void; disabled?: boolean }): JSX.Element {
  const [flag, setFlag] = createSignal<boolean | null>(stored(props.name), { ownedWrite: true });
  const shown = () => zoneShown({ auto: flag(), value: props.value, inUse: props.inUse, hubDefault: props.hubDefault });
  const options = createMemo(() => zoneOptions(props.value, props.hubDefault ? hubZoneName(props.inUse) : undefined, props.hubDefault ? undefined : props.inUse || "UTC"));
  let sentFor = "";
  createEffect(
    // Only once Auto-detect was picked on this device: opening the screen never writes a zone by itself.
    () => (props.ready && flag() === true ? props.value || props.inUse || "UTC" : ""),
    (now) => {
      const mine = systemZone();
      if (!now || now === mine || sentFor === `${now}>${mine}`) return;
      sentFor = `${now}>${mine}`;
      props.onChange(mine);
    },
  );
  const pick = (v: string) => {
    const on = v === AUTO_ZONE;
    setFlag(on);
    store(props.name, on);
    if (!on) return props.onChange(v);
    const mine = systemZone();
    if ((props.value || props.inUse || "") !== mine) props.onChange(mine);
  };
  return <Select aria-labelledby={props.id} value={shown()} disabled={props.disabled} options={options()} onChange={pick} />;
}
