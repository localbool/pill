// History / Revert (Sidebar Pages S4, Surface 3): a View's kept versions as a flat ledger, newest first, the live one
// marked, each older one with Revert. Reverting publishes that version again as a new one (the record keeps every
// version), so nothing is lost and it needs no confirm.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { toast } from "../kit/Toast";
import { fullTime } from "../times";
import { now } from "../ui";
import { revertView } from "./commands";
import { whenWords, type ViewRow } from "./model";

export function HistorySheet(props: { open: boolean; view: ViewRow; onClose: () => void }): JSX.Element {
  const [busy, setBusy] = createSignal<number | null>(null);
  const versions = () => [...props.view.versions].sort((a, b) => b.version - a.version);
  const revert = async (version: number) => {
    setBusy(version);
    const done = await revertView(props.view.id, version);
    setBusy(null);
    toast(done.ok ? `Reverted to v${version}` : done.why);
    if (done.ok) props.onClose();
  };
  return (
    <Sheet open={props.open} title="History" onClose={props.onClose} class="vw-sheet vw-history">
      <Show when={versions().length} fallback={<p class="vw-quiet">No earlier versions are kept.</p>}>
        <ul class="u-list vw-ledger" aria-label="Versions">
          <For each={versions()}>
            {(v) => (
              <li class="vw-lrow">
                <span class="vw-lv num">{`v${v.version}`}</span>
                <span class="vw-lt">
                  <span class="vw-ln">{v.note?.trim() || (v.reverted_from ? `Back to v${v.reverted_from}` : v.version === 1 ? "First version" : "New version")}</span>
                  <span class="vw-ls" title={fullTime(v.at)}>
                    {whenWords(v.at, now())}
                  </span>
                </span>
                <span class="vw-le">
                  <Show when={v.version !== props.view.version} fallback={<span class="vw-tag">Live</span>}>
                    <Btn kind="quiet" disabled={busy() !== null} aria-busy={busy() === v.version ? "true" : undefined} aria-label={`Revert to v${v.version}`} onClick={() => void revert(v.version)}>
                      Revert
                    </Btn>
                  </Show>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Sheet>
  );
}
