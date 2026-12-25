// The Deliverable View as the lab draws it (lab.mjs puts it in `deliverables/DeliverableView`'s place): the lab's own
// deliverable, by its id, through the real Deliverable Surface and its real adapter, with no hub to read from.

import type { JSX } from "@solidjs/web";
import { DeliverableSurface } from "../../../src/deliverables/DeliverableSurface";

export type DeliverableLoaded = Record<string, unknown>;

type LabDeliverable = { record: Record<string, unknown>; head: Record<string, unknown>; url: string; seq: number };

export function DeliverableView(props: { target: { kind: string; id: string }; placement: "inline" | "panel" | "fullpage" | "mobile" | "compare"; rev?: string | null; onLoaded?: (l: DeliverableLoaded) => void }): JSX.Element {
  const lab = (globalThis as unknown as { __prLab: { deliverables: Record<string, LabDeliverable>; theme: "dark" | "light" } }).__prLab;
  const d = lab.deliverables[props.target.id]!;
  return (
    <DeliverableSurface
      deliverable={d.record as never}
      revision={d.head as never}
      fileUrl={d.url}
      placement={props.placement}
      theme={lab.theme}
      me={{ kind: "member", member: "mem_1" } as never}
      notes={[]}
      latestSeq={d.seq}
      thread={"thr_01ARZ3NDEKTSV4RRFFQ69G5FAV"}
      canCompare={d.seq > 1}
      context="thread"
      sendCommand={async () => ({})}
      onDownload={() => {}}
      onUploadRevision={async () => {}}
      onPlacementChange={() => {}}
      onClose={() => {}}
      authorName={(a: { kind: string }) => (a.kind === "member" ? "You" : "Agent")}
    />
  );
}
