// Keeps the Home Screen and Lock Screen widgets' snapshot (`platform/widgetSnapshot.ts`) up to date on iOS and Android:
// watches the rows the widgets draw (the Inbox's asks, access requests and notices, the threads running or queued,
// the projects and their roles), and hands the app a new snapshot a moment after they settle (300 ms, never more than
// 2 s behind), only when it says something new; and at once as the app goes to the back, stamped now even when
// unchanged (the widgets' heartbeat). With the App lock on, titles and names are blanked first. Mounted with
// the platform runtime (`BridgeRuntime.tsx`), inside the model; nothing where the platform has no widgets.

import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Row } from "@pill/sync";
import type { PlatformBridge } from "../platform/types";
import { buildWidgetSnapshot, createWidgetPublisher } from "../platform/widgetSnapshot";
import { APP_LOCK_EVENT, APP_LOCK_KEY, appLockOn } from "../platform/bridgeRuntime";
import { WIDGETS_CLEARED_EVENT } from "../platform/native";
import { useModel } from "../model";
import { status, useRows } from "../sync";
import { place } from "../route";
import { askFromChannel, inboxCounts } from "./inbox";
import { integrationRows } from "../settings/integrations/rows";
import { listedNotice } from "../asks/rowAnswer";

/** The project the member last worked in on this device: Quick capture's default destination. */
export const RECENT_PROJECT_KEY = "pill.widgets.recentProject";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function readRecent(): string | null {
  try {
    return globalThis.localStorage?.getItem(RECENT_PROJECT_KEY) || null;
  } catch {
    return null;
  }
}

function keepRecent(project: string): void {
  try {
    globalThis.localStorage?.setItem(RECENT_PROJECT_KEY, project);
  } catch {
    // A storage the page may not write: Quick capture falls back to the first project.
  }
}

/** Starts the widgets' sync for this screen; a no-op where the platform has no widgets. */
export function useWidgetSync(platform: PlatformBridge, doc: Document = document): void {
  const widgets = platform.widgets;
  if (!widgets) return;
  const m = useModel();
  const integrations = integrationRows();
  const notices = useRows("notice", () => ({ kind: "notice" }));
  const running = useRows("thread", () => ({ kind: "thread", where: { state: "running" } }));
  const queued = useRows("thread", () => ({ kind: "thread", where: { state: "queued" } }));
  const roles = useRows("role", () => ({ kind: "role" }));
  const roleMap = createMemo(() => new Map(roles().map((r) => [str(r.id), r])));
  // With the App lock on, the widgets show counts only (`redactWidgetSnapshot`): nothing the lock keeps behind it.
  const [locked, setLocked] = createSignal(appLockOn(globalThis.localStorage), { ownedWrite: true });

  // The project the member is in, kept as Quick capture's default.
  createEffect(
    () => place().project,
    (project) => {
      if (project) keepRecent(project);
    },
  );

  const snapshot = createMemo(() => {
    const threads = m.askThreads();
    const listed = m.asks().filter((a) => !askFromChannel(threads.get(str(a.thread))));
    const requests = integrations.requests() as unknown as Row[];
    return buildWidgetSnapshot({
      paired: !!status()?.member,
      now: Date.now(),
      waiting: inboxCounts(m.asks(), threads, m.projectOf, requests).total,
      asks: listed,
      notices: notices().filter(listedNotice).length,
      threads: [...running(), ...queued()],
      projects: m.projects(),
      askThreads: threads,
      projectOf: m.projectOf,
      roles: roleMap(),
      recentProject: place().project || readRecent(),
      locked: locked(),
    });
  });

  const publisher = createWidgetPublisher((json) => widgets.sync(json), {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  });
  createEffect(snapshot, (s) => publisher.changed(s));
  // To the back: written at once and stamped now, even unchanged (the widgets' heartbeat, `updatedAt`).
  const away = () => {
    if (doc.visibilityState === "hidden") publisher.away();
  };
  doc.addEventListener("visibilitychange", away);
  // The App lock turned on or off (Settings, `setAppLock`; or another tab): written again, redacted or not.
  const relock = () => setLocked(appLockOn(globalThis.localStorage));
  const storage = (e: StorageEvent) => {
    if (e.key === APP_LOCK_KEY) relock();
  };
  globalThis.addEventListener?.(APP_LOCK_EVENT, relock);
  globalThis.addEventListener?.("storage", storage);
  // Cleared (sign-out, Sign in again): nothing held is written, now or as the page goes away.
  const cleared = () => publisher.end();
  globalThis.addEventListener?.(WIDGETS_CLEARED_EVENT, cleared);
  onCleanup(() => {
    doc.removeEventListener("visibilitychange", away);
    globalThis.removeEventListener?.(APP_LOCK_EVENT, relock);
    globalThis.removeEventListener?.("storage", storage);
    globalThis.removeEventListener?.(WIDGETS_CLEARED_EVENT, cleared);
    publisher.flush();
  });
}
