// The two ways through setup, above each working step: by hand in the guide, or handed to an agent the person already
// runs (a prompt of real `pill-hub` commands, with the checklist ticking live as they land).

import type { JSX } from "@solidjs/web";
import { Seg, openOnboarding } from "./parts";
import { firstOpen } from "./state";
import { useSetupDone } from "./context";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";

export function ModeBand(props: { agent: boolean }): JSX.Element {
  const done = useSetupDone();
  return (
    <Seg
      label={t("onboarding.mode.label")}
      value={props.agent ? "agent" : "hand"}
      options={[
        ["hand", t("onboarding.mode.hand")],
        ["agent", t("onboarding.agent.title")],
      ]}
      onPick={(v) => openOnboarding(v === "agent" ? "agent" : firstOpen(done()))}
    />
  );
}
