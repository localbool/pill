// The time zone pickers' pure parts: the zones listed, what is shown for a saved or unset zone, and this device's
// own zone. The picker itself is `zones.tsx`.

export const AUTO_ZONE = "auto";
export const AUTO_ZONE_NAME = "Auto-detect (System)";

export const ZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
})();

/** This device's own time zone. */
export function systemZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * The options a zone picker lists: Auto-detect, the hub's own zone where the picker offers it (`hub`, its label),
 * then every zone, with the saved zone and the zone in use kept in it when the list lacks them (Chrome's list has
 * no UTC). The same list whatever is shown, so a pick never redraws it.
 */
export function zoneOptions(saved: string, hub?: string, inUse?: string): Array<{ value: string; name: string }> {
  const extra = [...new Set([saved, inUse ?? ""])].filter((z) => z && !ZONES.includes(z));
  const zones = [...extra, ...ZONES];
  return [{ value: AUTO_ZONE, name: AUTO_ZONE_NAME }, ...(hub ? [{ value: "", name: hub }] : []), ...zones.map((z) => ({ value: z, name: z }))];
}

/** The label of the hub's own zone, named once the hub has said which it is. */
export const hubZoneName = (zone?: string) => (zone ? `This hub's zone (${zone})` : "This hub's zone");

/**
 * What a picker shows: Auto-detect only once picked on this device; else the saved zone; unset, the hub's own zone
 * where offered (`""`), else the zone in use.
 */
export function zoneShown(o: { auto: boolean | null; value: string; inUse?: string; hubDefault?: boolean }): string {
  if (o.auto === true) return AUTO_ZONE;
  if (o.value) return o.value;
  return o.hubDefault ? "" : o.inUse || "UTC";
}
