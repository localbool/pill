// Where a cold start opens: this device's Open on (`openOn.ts`, set on Settings' `OpenOnRow.tsx`), applied once.

import { createEffect } from "solid-js";
import { go, place } from "../route";
import { useRowsLoaded } from "../sync";
import { str } from "../ui";
import { inAppOn } from "../chat/inApp";
import { usingStandIn } from "../chat/inAppData";
import { COLD_HASH, bareAddress, readOpenOn, resolveOpenOn, waitsForRows } from "./openOn";

/**
 * Once, as the app first starts: when it was opened on no address of its own (``, `#`, `#/`) and nothing has moved it
 * since, it opens where this device's Open on says. A project or the In-app chat waits for the device's rows (never
 * more than `GIVE_UP_MS`), and anything already opened by then (a link, a press) wins.
 */
const GIVE_UP_MS = 8000;
/** The start this page load opened on was decided: never again, whatever is drawn again (M13). */
let booted = false;
export function useOpenOnBoot(): void {
  const pref = readOpenOn();
  if (booted || pref.kind === "home" || !bareAddress(COLD_HASH)) return void (booted = true);
  const started = Date.now();
  // Only a project or the In-app chat waits on rows; any other start asks for none.
  const waits = waitsForRows(pref);
  const projects = useRowsLoaded("project", () => (waits && pref.kind === "project" ? { kind: "project" } : null));
  const channels = useRowsLoaded("channel", () => (waits && pref.kind === "in_app" ? { kind: "channel" } : null));
  createEffect(
    () => ({
      ready: usingStandIn() || !waits || (pref.kind === "project" ? projects.loaded() : channels.loaded()),
      projects: projects.rows(),
      channels: channels.rows(),
    }),
    (s) => {
      if (booted) return;
      const here = place();
      // Moved already (a link, a notification, a press): that wins.
      if (!bareAddress(location.hash) || here.project || here.screen.kind !== "none" || Date.now() - started > GIVE_UP_MS) {
        booted = true;
        return;
      }
      if (!s.ready) return;
      booted = true;
      const to = resolveOpenOn(pref, {
        projects: s.projects.map((p) => ({ id: str(p.id), archived: str(p.state) === "archived" })),
        hasInApp: usingStandIn() || s.channels.some((c) => inAppOn(c)),
      });
      if (to.project || to.screen.kind !== "none") go(to, { replace: true });
    },
  );
}
