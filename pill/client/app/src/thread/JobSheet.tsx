// A tool call in the background, opened (UNIFIED_SPEC 7.2, T4): the kit's sheet titled with the job's label, its
// "Command" and its "Output" (the shipped `jobs/Output.tsx`, A17), and at its foot "Stop job" while it runs, then
// "Close". "Stop job" sends `job.stop` and rests as "Stopping" until the job's row changes (ruling 13): after 15 seconds
// with no change it can be pressed again. A command run on another machine (RC-1's remote commands), or in a folder
// named, says where above its command: the machine by name, never its id, and the folder.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Code, Sheet } from "../kit";
import { Output } from "../jobs/Output";
import { send, useRow } from "../sync";
import { str } from "../ui";
import { jobAlive, jobLabel } from "./blocks";
import { RETRY_MS } from "./stopping";

export function JobSheet(props: { job: string | null; onClose: () => void }): JSX.Element {
  const row = useRow("job", () => props.job);
  const state = () => str(row()?.state);
  const label = () => jobLabel(str(row()?.command)) || "A command";
  const node = createMemo(() => str(row()?.node) || null);
  const nodeRow = useRow("node", node);
  /** Where it ran, as key and value: the machine (a remote command's), and its folder (its home folder when none). */
  // Read from words alone: the row is a new object on every tick of output, and pairs made from it each time would have
  // <For> draw its rows afresh.
  const machineName = createMemo(() => str(nodeRow()?.name));
  const folder = createMemo(() => str(row()?.folder));
  const where = createMemo((): Array<[string, string]> => {
    if (node()) return [["Machine", machineName() || "Remote machine"], ["Folder", folder() || "Home folder"]];
    return folder() ? [["Folder", folder()]] : [];
  });
  const [stopping, setStopping] = createSignal(false, { ownedWrite: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The row moved (it stopped, or ended on its own), or another job opened: the press is answered.
  createEffect(
    () => [props.job, state()] as const,
    () => {
      clearTimeout(timer);
      setStopping(false);
    },
  );
  onCleanup(() => clearTimeout(timer));
  const stop = () => {
    const id = props.job;
    if (!id || stopping()) return;
    setStopping(true);
    clearTimeout(timer);
    timer = setTimeout(() => setStopping(false), RETRY_MS);
    try {
      const answer = send("job.stop", { job: id })?.answer;
      answer?.then(
        (a) => void (!(a && (a as { ok?: unknown }).ok) && setStopping(false)),
        () => setStopping(false),
      );
    } catch {
      setStopping(false);
    }
  };
  return (
    <Sheet
      open={!!props.job}
      title={label()}
      label={label()}
      onClose={() => props.onClose()}
      wide
      class="job-sheet"
      foot={
        <>
          <Show when={jobAlive(state())}>
            <Btn disabled={stopping()} aria-busy={stopping() ? "true" : undefined} onClick={stop}>
              {stopping() ? "Stopping" : "Stop job"}
            </Btn>
          </Show>
          <Btn onClick={() => props.onClose()}>Close</Btn>
        </>
      }
    >
      <Show when={props.job}>
        {(id) => (
          <div class="js-b">
            <Show when={where().length}>
              <dl class="js-kv" aria-label="Where it runs">
                <For each={where()}>
                  {([k, v]) => (
                    <div>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </Show>
            <section class="js-s" aria-labelledby={`js-c-${id()}`}>
              <h3 class="js-h" id={`js-c-${id()}`}>
                Command
              </h3>
              <Code code={str(row()?.command)} bare />
            </section>
            <section class="js-s" aria-labelledby={`js-o-${id()}`}>
              <h3 class="js-h" id={`js-o-${id()}`}>
                Output
              </h3>
              <Output job={id()} stop={false} label={`Output of ${label()}`} />
            </section>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
