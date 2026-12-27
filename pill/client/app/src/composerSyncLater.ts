// When the composer's sync (`composerSync.ts`) is fetched and started: once the hub offers a part of it, and the first
// wave of what comes after the launch is in (`shell/ahead.ts`), so no launch asks for it. A hub that offers neither part
// never has it asked for; one that comes to offer one (updated while this page is open) has it then. What was changed on
// this device meanwhile is told as it starts, as what was changed with no line is.

import { createEffect, createSignal } from "solid-js";
import { onDraftsWiped } from "./drafts";
import { hasFeature } from "./features";

/** Fetches it (`load`) and starts it, once, the first time `offered` is called. After `wiped` (this device signed out,
 *  here or in another tab) it never starts, on its way or not: nothing of the hub's is put back on this device. */
export function startsOnce(load: () => Promise<{ startComposerSync: () => void }>): { offered: () => Promise<void>; wiped: () => void } {
  let asked = false;
  let over = false;
  return {
    offered: async () => {
      if (asked || over) return;
      asked = true;
      const m = await load();
      if (!over) m.startComposerSync();
    },
    wiped: () => void (over = true),
  };
}

/** Mounted once, in the main window; draws nothing. `after`: the first wave is in (`frameReady`, App.tsx). */
export function ComposerSyncLater(props: { after: Promise<unknown> }): null {
  const sync = startsOnce(() => import("./composerSync"));
  onDraftsWiped(sync.wiped);
  const [launched, setLaunched] = createSignal(false);
  void props.after.then(() => setLaunched(true));
  createEffect(
    () => launched() && (hasFeature("synced_snippets") || hasFeature("synced_drafts")),
    (wanted) => {
      if (wanted) void sync.offered().catch((err) => console.error("composer sync", err));
    },
  );
  return null;
}
