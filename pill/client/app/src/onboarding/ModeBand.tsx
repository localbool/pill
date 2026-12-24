// The two ways through setup, above each working step: by hand in the guide, or handed to an agent the person already
// runs (a prompt of real `pill-hub` commands, with the checklist ticking live as they land).

import type { JSX } from "@solidjs/web";
import { Seg, openOnboarding } from "./parts";
import { firstOpen } from "./state";
import { useSetupDone } from "./context";

export function ModeBand(props: { agent: boolean }): JSX.Element {
  const done = useSetupDone();
  return (
    <Seg
      label="How to set up"
      value={props.agent ? "agent" : "hand"}
      options={[
        ["hand", "Set up by hand"],
        ["agent", "Hand it to your agent"],
      ]}
      onPick={(v) => openOnboarding(v === "agent" ? "agent" : firstOpen(done()))}
    />
  );
}
