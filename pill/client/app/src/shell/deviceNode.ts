// The desktop app's own screen, linked to the machine it runs on (`Device.node`, `device.set_node`), so its hub tells the
// two as one: active while either is. The shell pairs a new one so; this links one paired before it did, once. Never
// again after: a link its member took away stays away. Fetched as the app starts, by the desktop app alone (`App.tsx`).

import { createEffect, createRoot, runWithOwner } from "solid-js";
import type { Row } from "@pill/sync";
import { deviceNodeOffered } from "../features";
import { hereMachine } from "../settings/integrations/api";
import { selfDevice } from "../settings/deviceState";
import { send, status, useRow } from "../sync";
import { str } from "../ui";
import { desktopMode } from "./workspace";

/** Where this device keeps that its link to a machine was made, or asked for, before. */
export const triedKey = (device: string, node: string): string => `pill.device-node.${device}.${node}`;

/**
 * What to do of this screen's link to the machine it is on: `link` it; `keep` that it was linked, so it is never linked
 * again by itself; or nothing (either is not known yet or has no access, a sandbox, or it was tried before).
 */
export function linkStep(device: Row | null | undefined, node: Row | null | undefined, tried: boolean): "link" | "keep" | "" {
  if (tried || !device || device.revoked) return "";
  if (str(device.node)) return "keep";
  return node && !node.revoked && !node.sandbox ? "link" : "";
}

/** The hub's refusals that would be the same at every start. Any other (it is full, busy or being moved) may pass. */
const FINAL = new Set<unknown>(["invalid", "not_allowed", "not_found"]);
/** Whether the hub's answer settles the link for good, made or refused, so it is never asked for again. */
export const linkSettled = (answer: { ok: boolean; rejected?: { why?: unknown } | null }): boolean => answer.ok || FINAL.has(answer.rejected?.why);

const tried = (key: string): boolean => {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    // Where nothing can be kept, nothing is linked by itself: it could not be known to be the first time.
    return true;
  }
};
const keep = (key: string): void => {
  try {
    localStorage.setItem(key, "1");
  } catch {}
};

let following = false;
/** Follows this screen's device and its machine for as long as the page lasts, and links the two once. */
export function linkThisDevice(): void {
  const here = hereMachine();
  // Connected to another device's Pill, the machine is that hub's to know, and its member's to say.
  if (following || !here || desktopMode() !== "local") return;
  following = true;
  runWithOwner(null, () =>
    createRoot(() => {
      // Read only once caught up: a copy kept from before may lack the link its member made, or took away, since, or
      // that the machine lost its access, and a link made by it would undo theirs.
      const self = () => (status()?.caughtUp && deviceNodeOffered() ? selfDevice() : "");
      const device = useRow("device", self);
      const node = useRow("node", () => (self() ? here : ""));
      const asked = new Set<string>();
      createEffect(
        () => {
          const id = self();
          const key = id ? triedKey(id, here) : "";
          return { id, key, step: id && device()?.id === id ? linkStep(device(), node(), asked.has(key) || tried(key)) : "" };
        },
        ({ id, key, step }) => {
          if (!step) return;
          if (step === "keep") return keep(key);
          asked.add(key);
          // A refusal is an answer too: one that may pass, or an answer that was lost, is asked again at the next start.
          send("device.set_node", { device: id, node: here }).answer.then(
            (answer) => {
              if (linkSettled(answer)) keep(key);
            },
            () => undefined,
          );
        },
      );
    }),
  );
}
