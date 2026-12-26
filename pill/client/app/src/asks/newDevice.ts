import type { Row } from "@pill/sync";

const NEW_DEVICE = "new-device:";

/** The device the hub's notice says signed in, or null for any other notice. */
export function newDeviceOf(notice: Row | null | undefined): string | null {
  const from = notice?.from as Row | undefined;
  const key = notice?.key;
  return from?.kind === "hub" && typeof key === "string" && key.startsWith(NEW_DEVICE) ? key.slice(NEW_DEVICE.length) : null;
}
