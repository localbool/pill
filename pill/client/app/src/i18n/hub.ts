// Joins the app's language (`store.ts`) to the member's hub, as `appearance/hub.ts` does the Appearance choices: read from
// the member's own row as it is predicted, so it never falls behind the row, and a refusal thrown, which takes the
// choice back.

// Chinese type (the reading line, no tracking, labels kept whole), with the first screen and after every other sheet
// (chunks.ts, `cjk`), so not among main.tsx's own. A page in English matches next to none of it.
import "../design/cjk.css";
import { createEffect, createMemo, createRoot } from "solid-js";
import { resolveMemberUiPrefs } from "@pill/sync";
import { hasFeature } from "../features";
import { onHubSwitch } from "../shell/hubSwitch";
import { status, the, useRow } from "../sync";
import { connectLocale, dropLocaleChoice, forgetLocale } from "./store";

let joined = false;

export function joinLocale(): void {
  if (joined) return;
  joined = true;
  createRoot(() => {
    const out = createMemo(() => !!status()?.signedOut);
    const mine = useRow("member", () => (out() ? null : (status()?.member ?? null)));
    connectLocale({
      // Signed out it is not said: what the status still has of the hub's features was for the member who left.
      offered: () => (!out() && status()?.features ? hasFeature("i18n_chinese") : null),
      // No row yet is undefined: what this device last knew stays. A row that says none is System. Until the catch-up has
      // brought the hub's own (`first`), the row is the device's copy, maybe older than the choice kept beside it.
      pref: () => {
        const m = out() || !status()?.first ? null : mine();
        return m ? resolveMemberUiPrefs(m).locale : undefined;
      },
      save: async (locale) => {
        const a = await the().setMemberUiPrefs({ locale }).answer;
        if (!a.ok) throw new Error(String((a as { reason?: unknown }).reason ?? "refused"));
      },
    });
    onHubSwitch(dropLocaleChoice);
    // Signed out from elsewhere: the language was the member's.
    createEffect(out, (gone) => {
      if (gone) forgetLocale();
    });
  });
}
