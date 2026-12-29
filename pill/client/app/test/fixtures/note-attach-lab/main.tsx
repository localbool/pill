// The page of deliverables-note-attach-window-browser.test.mjs: a deliverable's Notes with the app's own Attach, handed in
// as App.tsx does (`bootNoteAttach`), so its paperclip opens the real Attach window (attach/RefPicker.tsx) from a file of
// its own, fetched on the first press. Drawn by the integration health lab (test/integration-health-lab.mjs), the hub
// stood in by `globalThis.__ih`. `__attachLab`: `mount()`, `unmount()`, and `sent`, the commands Notes sent.

import { render } from "@solidjs/web";
import "virtual:ih-lab-css";
import "../../../src/deliverables/deliverables.css";
import sprite from "../../../src/design/sprite.svg?raw";
import { DeliverableSurface } from "../../../src/deliverables/DeliverableSurface";
import { bootNoteAttach } from "../../../src/deliverables/notes/noteAttachRegistry";

const PROJECT = { id: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAW", name: "Finance" };
const THREAD = { id: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "Q4 plan", state: "open", project: PROJECT.id };
const OTHER = { id: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAX", title: "Supplier replies", state: "open", project: PROJECT.id };
const TASK = { id: "itm_01ARZ3NDEKTSV4RRFFQ69G5FB1", title: "Reconcile the ledger totals", state: "open", project: PROJECT.id };
const OUTCOME = { id: "out_01ARZ3NDEKTSV4RRFFQ69G5FB0", title: "Close Q4 books", state: "open", project: PROJECT.id };
Object.assign(globalThis, {
  __ih: {
    rows: { thread: { [THREAD.id]: THREAD, [OTHER.id]: OTHER }, item: { [TASK.id]: TASK }, outcome: { [OUTCOME.id]: OUTCOME }, project: { [PROJECT.id]: PROJECT } },
    list: { project: [PROJECT], thread: [THREAD, OTHER], item: [TASK], outcome: [OUTCOME], compartment: [], sidebar_page: [] },
    sent: [],
    went: [],
  },
});

document.documentElement.dataset.mode = "ink";
const holder = document.createElement("div");
holder.style.display = "none";
holder.innerHTML = sprite;
document.body.prepend(holder);
bootNoteAttach();

const ME = { kind: "member", member: "mem_1" };
const FILE = { id: "del_01ARZ3NDEKTSV4RRFFQ69G5FAY", name: "plan.md", media_type: "text/markdown", source: { kind: "artifact", attachment: "att_v" }, scope: "owner", project: PROJECT.id, thread: THREAD.id, revision_count: 1, head_revision: "rev_1", archived: false, created_at: 0, updated_at: 0, created_by: ME, rev: 0, created_rev: 0 };
const REVISION = { id: "rev_1", deliverable: FILE.id, seq: 1, state: "committed", parents: [], actor: ME, summary: "", created_at: 0, byte_size: 7 };
/** The file itself is not what is tried here: its words, drawn plainly. */
const plain = { id: "plain", kind: "data", canHandle: () => true, capabilities: () => ({ view: true, annotate: true, edit: false, search: false, outline: false, compare: false, selectors: [] }), Component: () => <p>Q4 plan</p> };

const sent: { name: string; args: unknown }[] = [];
const root = document.getElementById("root")!;
root.style.cssText = "position:fixed;inset:0;display:grid";
let drop: (() => void) | null = null;
const lab = {
  sent,
  mount() {
    drop = render(
      () => (
        <div class="bd" style="display:grid;min-width:0;height:100%">
          <DeliverableSurface
            deliverable={FILE as never}
            revision={REVISION as never}
            fileUrl="/plan.md"
            placement="panel"
            theme="dark"
            me={ME as never}
            notes={[]}
            thread={THREAD.id}
            sendCommand={(async (name: string, args: unknown) => (sent.push({ name, args }), {})) as never}
            adapter={plain as never}
            onStartThread={async () => null}
            onPlacementChange={() => {}}
            onClose={() => {}}
            notesOpen
            authorName={() => "You"}
          />
        </div>
      ),
      root,
    );
  },
  unmount() {
    drop?.();
    drop = null;
  },
};
Object.assign(globalThis, { __attachLab: lab });
