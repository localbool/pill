// A thread named by its title, as a link that leaves Settings for it: a cloud sandbox's thread, an Agent-Managed
// server's managing thread. Never its id: "A thread" until the device holds its row.

import type { JSX } from "@solidjs/web";
import { go as goApp } from "../route";
import { useRow } from "../sync";
import { str } from "../ui";
import { leaveSettings } from "./areaPage";

/** The thread a sandbox runs for, by its title once the device holds it: a link to the thread, which leaves Settings. */
export function ThreadName(props: { id: string; project: string; title?: string; class?: string }): JSX.Element {
  const t = useRow("thread", () => (props.id.startsWith("thr_") ? props.id : null));
  const title = () => str(t()?.title) || props.title || "A thread";
  return (
    <button type="button" class={props.class ? `lk ${props.class}` : "lk"} onClick={() => (leaveSettings(), goApp({ project: str(t()?.project) || props.project || null, screen: { kind: "thread", id: props.id } }))}>
      {title()}
    </button>
  );
}
