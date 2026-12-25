// Folder access (File access under Places, and a project's Folders): which folders agents read and write on the
// machines. Each choice is written at once; one refused goes back to what stands, its reason under it. Drawn only where
// the hub says `folder_access_policy`.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useModel } from "../model";
import { useRows } from "../sync";
import { iso, str } from "../ui";
import { Sheet } from "../kit/Sheet";
import { Seg } from "../kit/Field";
import { Btn } from "../kit/Button";
import { LSwitch, LWords, Why, uid, useAct } from "./Form";
import { LRow, LRows, LSection } from "./DetailParts";
import { isMachine, FOLDER_WORDS } from "./projectPage";
import { ACCESS_CHOICES, ACCESS_WORDS, inheritedLine, inheritedMode, machineMode, overridesOf, overridesValue, projectAccessLine, projectMode, workspaceMode } from "./folderAccess";
import type { FolderPick } from "./folderAccess";
import "../design/folder-access.css";

/** A choice of three at a row's end, its row's whole width on a phone and in a sheet. */
function AccessRow(props: { name: string; label: string; line?: string; lineFault?: boolean; value: FolderPick; options: typeof ACCESS_CHOICES; busy: boolean; data?: Record<`data-${string}`, string>; onPick: (v: FolderPick) => Promise<boolean> }): JSX.Element {
  const id = uid("fa");
  // What was picked, shown until the row says it (or the hub refuses it), so the choice never springs back meanwhile.
  const [picked, setPicked] = createSignal<FolderPick | null>(null);
  createEffect(
    () => props.value,
    () => void setPicked(null),
  );
  const pick = (v: FolderPick) => {
    if (props.busy) return;
    setPicked(v);
    void props.onPick(v).then((ok) => !ok && setPicked(null));
  };
  return (
    <li {...(props.data ?? {})}>
      <div class="us-row fa-r">
        <LWords name={props.name} nameId={id} line={props.line} lineFault={props.lineFault} />
        <span class="us-row-e fa-e">
          <Seg label={props.label} class="fa-seg" value={picked() ?? props.value} options={props.options} onChange={pick} />
        </span>
      </div>
    </li>
  );
}

/** The workspace's: every folder, or only what each project is given. */
export function WorkspaceFolderAccess(): JSX.Element {
  const m = useModel();
  const own = useAct("Not changed");
  const all = () => workspaceMode(m.workspace() as Row | null) === "all_folders";
  return (
    <LSection name="Folder access">
      <LRows>
        <LSwitch
          name="All folders"
          line={all() ? ACCESS_WORDS.readWrite : ACCESS_WORDS.fine_grained}
          help="Off: agents use a project's folders and the paths you allow, and still see folder names so they can ask."
          checked={all()}
          disabled={own.busy()}
          onChange={(on) => own.act("workspace.set_folder_access", { mode: on ? "all_folders" : "fine_grained" })}
        />
      </LRows>
      <Why why={own.why()} />
    </LSection>
  );
}

/** One machine's, set while it is offline too: the hub holds agents to it. */
export function MachineFolderAccess(props: { n: Row; name: string }): JSX.Element {
  const m = useModel();
  const own = useAct("Not changed");
  const mode = () => machineMode(props.n);
  return (
    <LSection name="Folder access" class="fa-m">
      <LRows>
        <AccessRow
          name="Agent access"
          label={`Agent access on ${props.name}`}
          line={mode() ? undefined : inheritedLine(workspaceMode(m.workspace() as Row | null))}
          value={mode() ?? ""}
          options={ACCESS_CHOICES}
          busy={own.busy()}
          onPick={(v) => own.act("node.set_folder_access", { node: str(props.n.id), ...(v ? { mode: v } : {}) })}
        />
      </LRows>
      <Why why={own.why()} />
    </LSection>
  );
}

/** A project's own, over its ledger of folders, and the machines it is told apart on, in their sheet. */
export function ProjectFolderAccess(props: { project: Row }): JSX.Element {
  const m = useModel();
  const own = useAct("Not changed");
  const one = useAct("Not changed");
  const rows = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const nodes = createMemo(() => rows().filter(isMachine));
  const ws = () => m.workspace() as Row | null;
  const id = () => str(props.project.id);
  const pname = () => str(props.project.name) || "this project";
  const [open, setOpen] = createSignal(false);
  // The machine a refusal is about: its reason is said under its row alone.
  const [at, setAt] = createSignal("");
  const mode = () => projectMode(props.project);
  const overrides = createMemo(() => overridesOf(props.project));
  // One told apart on a machine since removed: kept in the list, to be put back to Inherit.
  const gone = createMemo(() => overrides().filter((o) => !nodes().some((n) => str(n.id) === o.node)));
  const on = (node: string): FolderPick => overrides().find((o) => o.node === node)?.mode ?? "";
  const pick = (node: string, v: FolderPick) => {
    setAt(node);
    return one.act("project.set_folder_access", { project: id(), node, ...(v ? { mode: v } : {}) });
  };
  const close = () => (setOpen(false), setAt(""), one.setWhy(""));
  return (
    <>
      <LRows label="Folder access" class="fa-p">
        <AccessRow
          name="Agent access"
          label={`Agent access for ${pname()}`}
          line={projectAccessLine(ws(), nodes(), props.project) || undefined}
          value={mode() ?? ""}
          options={ACCESS_CHOICES}
          busy={own.busy()}
          onPick={(v) => own.act("project.set_folder_access", { project: id(), ...(v ? { mode: v } : {}) })}
        />
        <LRow class="fa-o" name="Machine overrides" value={overridesValue(props.project, nodes())} onOpen={() => setOpen(true)} />
      </LRows>
      <Why why={own.why()} />
      <Sheet open={open()} title="Machine overrides" class="fa-sh" onClose={close} foot={<Btn kind="pri" onClick={close}>Done</Btn>}>
        <LRows label={`Machine overrides for ${pname()}`}>
          <For each={nodes()} keyed={(n) => str(n.id)}>
            {(n) => (
              <AccessRow
                name={str(n().name) || "Machine"}
                label={`Agent access for ${pname()} on ${str(n().name) || "this machine"}`}
                line={at() === str(n().id) && one.why() ? one.why() : on(str(n().id)) ? undefined : inheritedLine(inheritedMode(ws(), n(), props.project))}
                lineFault={at() === str(n().id) && !!one.why()}
                value={on(str(n().id))}
                options={ACCESS_CHOICES}
                busy={one.busy()}
                data={{ "data-machine": str(n().id) }}
                onPick={(v) => pick(str(n().id), v)}
              />
            )}
          </For>
          <For each={gone()} keyed={(o) => o.node}>
            {(o) => (
              <LRow
                name={FOLDER_WORDS.unavailable}
                line={at() === o().node && one.why() ? one.why() : ACCESS_WORDS[o().mode]}
                lineFault={at() === o().node && !!one.why()}
                end={
                  <button type="button" class="u-btn quiet" disabled={one.busy()} onClick={() => void pick(o().node, "")}>
                    Remove
                  </button>
                }
              />
            )}
          </For>
        </LRows>
        <Show when={!nodes().length && !gone().length}>
          <p class="us-none">{iso("No machines yet")}</p>
        </Show>
      </Sheet>
    </>
  );
}
