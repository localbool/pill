// A machine asked for a fresh report of its permissions while a screen that shows them is drawn: the access panel
// (`CuaAccessPanel.tsx`) and the setup guide's Permissions step. Every 5 seconds (`RECHECK_MS`), and at once when the
// window gets the focus back or comes into sight (the return from System Settings). Each look starts a process on the
// machine, so one machine is asked once in a few seconds however many screens show it.

import { createEffect } from "solid-js";
import type { Accessor } from "solid-js";
import { send, status } from "../sync";
import { RECHECK_MS } from "./access";

/** A command's answer: taken, or refused with the hub's reason. Nothing sent reads as refused. */
export function answerOf(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; reason?: unknown }> {
  const sent = send(name, args)?.answer as Promise<{ ok: boolean; reason?: unknown }> | undefined;
  return sent ?? Promise.resolve({ ok: false });
}

/** When each machine was last asked for a fresh report, from any screen. */
const lastAsked = new Map<string, number>();

/** Asks a machine for a fresh report, unless it was asked within `within` ms. Its answer says nothing here. */
export function askFresh(node: string, within: number): void {
  const now = Date.now();
  if (!node || now - (lastAsked.get(node) ?? 0) < within) return;
  lastAsked.set(node, now);
  void answerOf("node.cua_refresh", { node }).catch(() => undefined);
}

export interface Fresh {
  /** Something can still change: looked at again while this holds. */
  on: Accessor<boolean>;
  /** The machine, by its node id. */
  node: Accessor<string>;
  /** It is to be asked: it has said its computer use once (the record refuses a look before that), and what is waited
   *  for is its own to say. */
  said: Accessor<boolean>;
  /** Read on the same beat, from this device and not the machine. */
  also?: () => void;
}

/** Keeps a machine's report fresh while `on`. What it gives looks once more now, unless one was asked for within `ms`. */
export function useFresh(f: Fresh): (within: number) => void {
  const fresh = (within: number) => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    f.also?.();
    // Only on a line that is open: an ask kept in the outbox would all go at once on reconnect.
    if (status()?.line !== "open" || !f.said()) return;
    askFresh(f.node(), within);
  };
  createEffect(f.on, (on) => {
    if (!on || typeof window === "undefined") return;
    fresh(1000);
    const every = setInterval(() => fresh(RECHECK_MS - 500), RECHECK_MS);
    const back = () => fresh(1000);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  });
  return fresh;
}
